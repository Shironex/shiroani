import { create } from 'zustand';
import { maybeDevtools } from '@/stores/utils/maybeDevtools';
import {
  type BackendStoreSlice,
  initialBackendState,
  createBackendActions,
  createBackendListeners,
} from '@/stores/utils/createBackendStore';
import { createFilteredListSelector } from '@/stores/utils/createFilteredListSelector';
import {
  type FeedItem,
  type FeedSource,
  type FeedCategory,
  type FeedLanguage,
  type FeedGetItemsPayload,
  type FeedGetItemsResult,
  type FeedGetSourcesResult,
  type FeedGetArticlePayload,
  type FeedGetArticleResult,
  type FeedMarkReadPayload,
  type FeedGetReadIdsResult,
  type FeedSetLastVisitedPayload,
  type FeedGetLastVisitedResult,
  FeedEvents,
  FEED_STARTUP_REFRESH_SETTING_KEY,
} from '@shiroani/shared';
import { toast } from 'sonner';
import { invokeBackend } from '@/lib/backend';
import { createLocalStorageAccessor } from '@/lib/persisted-storage';
import i18n from '@/lib/i18n';
import { createLogger } from '@shiroani/shared';

const logger = createLogger('FeedStore');

const PAGE_SIZE = 30;
const REFRESH_FALLBACK_MS = 35_000;
/** The backend gives the page itself 12 s to download, then has to parse it. */
const ARTICLE_TIMEOUT_MS = 20_000;
const MAX_READ_IDS = 5000;

async function isStartupRefreshEnabled(): Promise<boolean> {
  try {
    const value = await window.electronAPI?.store?.get<boolean>(FEED_STARTUP_REFRESH_SETTING_KEY);
    return value === true;
  } catch (error) {
    logger.warn('Failed to read feed startup refresh setting:', error);
    return false;
  }
}

/**
 * Feed store state
 */
interface FeedState extends BackendStoreSlice {
  items: FeedItem[];
  sources: FeedSource[];
  total: number;
  hasMore: boolean;
  categoryFilter: FeedCategory | 'all';
  languageFilter: FeedLanguage | 'all';
  sourceFilter: number | null;
  isRefreshing: boolean;
  isBootstrapping: boolean;
  lastRefreshNewCount: number | null;
  /** Epoch ms of the last time the user opened the Feed view. Items published after this are "unread" from the newtab greeting's perspective. */
  lastVisitedAt: number;
  /** Persistent set of feed item IDs the user has opened in the reader. */
  readIds: Set<number>;
  /**
   * Per-item on-demand article extraction state (Phase 2), keyed by item id.
   * `articleContent` holds successfully extracted HTML; `articleStatus` tracks
   * the in-flight / failed lifecycle so the reader can show a loader or fall
   * back to the teaser + CTA. Session-scoped (not persisted).
   */
  articleContent: Record<number, string>;
  articleStatus: Record<number, 'loading' | 'error'>;
}

/**
 * Feed store actions
 */
interface FeedActions {
  fetchItems: (loadMore?: boolean, options?: { bootstrapIfEmpty?: boolean }) => void;
  /** First load at startup. */
  loadInitialData: () => void;
  /** Reload the first page, unless the user has already loaded more pages. */
  refreshAfterResume: () => void;
  fetchSources: () => void;
  refreshFeeds: (options?: { isBootstrap?: boolean }) => void;
  setCategoryFilter: (category: FeedCategory | 'all') => void;
  setLanguageFilter: (language: FeedLanguage | 'all') => void;
  setSourceFilter: (sourceId: number | null) => void;
  toggleSource: (id: number, enabled: boolean) => void;
  /** Stamp `lastVisitedAt` to now — resets the newtab unread count. */
  markAllSeen: () => void;
  /** Persist a single feed item as "read" (idempotent). */
  markRead: (id: number) => void;
  /**
   * Pull the durable read-id set from the feed DB and merge it into local state.
   * Called on first load so read indicators survive a reinstall (the DB
   * outlives the renderer's localStorage cache).
   */
  rehydrateReadIds: () => void;
  /**
   * Lazily extract the full article body for a teaser-only item (Phase 2).
   * No-op when the item already carries `contentHtml`, when extraction has
   * already succeeded, or while a request is in flight. On failure leaves the
   * status as `'error'` so the reader falls back to the teaser + CTA.
   */
  loadArticleContent: (item: FeedItem) => void;
  /**
   * Mark every currently-loaded feed item as read. Distinct from {@link markAllSeen},
   * which only bumps the newtab greeting's `lastVisitedAt` timestamp — this one
   * permanently flags the items themselves so they stop rendering the "unread" glow.
   */
  markAllRead: () => void;
  initListeners: () => void;
  cleanupListeners: () => void;
}

const LAST_VISITED_STORAGE_KEY = 'shiroani:feedLastVisitedAt';
const READ_IDS_STORAGE_KEY = 'shiroani:feedReadIds';

const lastVisitedStorage = createLocalStorageAccessor<number>(LAST_VISITED_STORAGE_KEY, {
  parse: raw => {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  },
  serialize: ts => String(ts),
  fallback: 0,
});

const readIdsStorage = createLocalStorageAccessor<Set<number>>(READ_IDS_STORAGE_KEY, {
  parse: raw => {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = new Set<number>();
    for (const v of parsed) {
      if (typeof v === 'number' && Number.isFinite(v)) ids.add(v);
    }
    return ids;
  },
  serialize: ids => JSON.stringify(Array.from(ids)),
  fallback: new Set(),
});

function getPersistedLastVisitedAt(): number {
  return lastVisitedStorage.get();
}

function persistLastVisitedAt(ts: number) {
  // Local cache for instant startup; the durable copy lives in the feed DB.
  lastVisitedStorage.set(ts);
  void invokeBackend<FeedSetLastVisitedPayload, { ok: boolean }>(FeedEvents.SET_LAST_VISITED, {
    lastVisitedAt: ts,
  }).catch((err: Error) => {
    logger.warn('Failed to persist feed last-visited to DB:', err.message);
  });
}

function getPersistedReadIds(): Set<number> {
  return readIdsStorage.get();
}

/**
 * Mirror the read-id set to localStorage. This is now a fast local cache for
 * instant UI on next launch (and the only store on web builds without the feed
 * DB); the durable source of truth is the feed DB via {@link FeedEvents.MARK_READ},
 * which survives a reinstall.
 */
function cacheReadIdsLocally(ids: Set<number>) {
  readIdsStorage.set(ids);
}

/** Persist newly-read ids to the feed DB (durable across reinstall). */
function persistReadIdsToDb(ids: number[]) {
  if (ids.length === 0) return;
  void invokeBackend<FeedMarkReadPayload, { ok: boolean }>(FeedEvents.MARK_READ, {
    ids,
  }).catch((err: Error) => {
    logger.warn('Failed to persist feed read-state to DB:', err.message);
  });
}

type FeedStore = FeedState & FeedActions;

export const useFeedStore = create<FeedStore>()(
  maybeDevtools(
    (set, get) => {
      const backendActions = createBackendActions<FeedStore>(set, 'feed');
      let refreshFallbackTimer: ReturnType<typeof setTimeout> | null = null;

      const clearRefreshFallback = () => {
        if (refreshFallbackTimer) {
          clearTimeout(refreshFallbackTimer);
          refreshFallbackTimer = null;
        }
      };

      const scheduleRefreshFallback = () => {
        clearRefreshFallback();
        refreshFallbackTimer = setTimeout(() => {
          if (!get().isRefreshing) return;

          logger.warn('Feed refresh completion event missing, falling back to a direct fetch');
          set({ isRefreshing: false, isBootstrapping: false }, undefined, 'feed/refreshFallback');
          get().fetchItems();
        }, REFRESH_FALLBACK_MS);
      };

      const { initListeners, cleanupListeners: cleanupBackendListeners } =
        createBackendListeners<FeedStore>(get, set, 'feed', {
          listeners: [
            {
              // Broadcast after a source is toggled (in this or another window).
              // Previously emitted by the backend but consumed by nobody, so a
              // toggle wouldn't propagate; wire it to keep source state in sync.
              event: FeedEvents.SOURCES_RESULT,
              handler: data => {
                const { sources } = data as FeedGetSourcesResult;
                set({ sources: sources ?? [] }, undefined, 'feed/sourcesBroadcast');
              },
            },
            {
              event: FeedEvents.NEW_ITEMS,
              handler: data => {
                const { newItemsCount } = data as { newItemsCount: number };
                clearRefreshFallback();
                logger.info(`${newItemsCount} new feed items available`);
                set(
                  {
                    isRefreshing: false,
                    isBootstrapping: false,
                    lastRefreshNewCount: newItemsCount,
                  },
                  undefined,
                  'feed/refreshComplete'
                );
                // Re-fetch items to include the new ones
                get().fetchItems();
              },
            },
          ],
        });

      const cleanupListeners = () => {
        clearRefreshFallback();
        cleanupBackendListeners();
      };

      return {
        // State
        ...initialBackendState,
        items: [],
        sources: [],
        total: 0,
        hasMore: false,
        categoryFilter: 'all',
        languageFilter: 'all',
        sourceFilter: null,
        isRefreshing: false,
        isBootstrapping: false,
        lastRefreshNewCount: null,
        lastVisitedAt: getPersistedLastVisitedAt(),
        readIds: getPersistedReadIds(),
        articleContent: {},
        articleStatus: {},

        // Backend actions
        ...backendActions,

        // Actions
        fetchItems: (loadMore?: boolean, options?: { bootstrapIfEmpty?: boolean }) => {
          const { categoryFilter, languageFilter, sourceFilter, items, isLoading } = get();

          // Prevent duplicate requests
          if (isLoading) return;

          const offset = loadMore ? items.length : 0;

          set({ isLoading: true }, undefined, loadMore ? 'feed/loadingMore' : 'feed/fetching');

          const payload: FeedGetItemsPayload = {
            category: categoryFilter,
            language: languageFilter,
            sourceId: sourceFilter ?? undefined,
            limit: PAGE_SIZE,
            offset,
          };

          invokeBackend<FeedGetItemsPayload, FeedGetItemsResult>(FeedEvents.GET_ITEMS, payload)
            .then(data => {
              if (loadMore) {
                set(
                  state => {
                    // Deduplicate: only append items not already in the list
                    const existingIds = new Set(state.items.map(i => i.id));
                    const newItems = data.items.filter(i => !existingIds.has(i.id));
                    return {
                      items: [...state.items, ...newItems],
                      total: data.total,
                      hasMore: data.hasMore,
                      isLoading: false,
                      error: null,
                    };
                  },
                  undefined,
                  'feed/loadedMore'
                );
              } else {
                const shouldBootstrap =
                  options?.bootstrapIfEmpty === true &&
                  data.items.length === 0 &&
                  categoryFilter === 'all' &&
                  languageFilter === 'all' &&
                  sourceFilter === null;

                set(
                  {
                    items: data.items,
                    total: data.total,
                    hasMore: data.hasMore,
                    isLoading: false,
                    isBootstrapping: shouldBootstrap,
                    error: null,
                  },
                  undefined,
                  'feed/result'
                );

                if (shouldBootstrap) {
                  get().refreshFeeds({ isBootstrap: true });
                }
              }
            })
            .catch((err: Error) => {
              logger.error('Failed to fetch feed items:', err.message);
              set(
                { isLoading: false, isBootstrapping: false, error: err.message },
                undefined,
                'feed/fetchError'
              );
            });
        },

        loadInitialData: () => {
          get().fetchSources();
          get().rehydrateReadIds();
          void isStartupRefreshEnabled().then(enabled => {
            get().fetchItems(false, { bootstrapIfEmpty: enabled });
          });
        },

        refreshAfterResume: () => {
          // A reload would replace those pages with page one and lose the user's place.
          // New items still arrive through NEW_ITEMS.
          if (get().items.length > PAGE_SIZE) return;
          get().loadInitialData();
        },

        fetchSources: () => {
          invokeBackend<Record<string, never>, FeedGetSourcesResult>(FeedEvents.GET_SOURCES, {})
            .then(data => {
              set({ sources: data.sources ?? [] }, undefined, 'feed/sourcesResult');
            })
            .catch((err: Error) => {
              logger.error('Failed to fetch feed sources:', err.message);
              // Surface it — a silent failure leaves the source filter empty
              // with no explanation. (The items path already renders an error.)
              toast.error(i18n.t('common:errors.loadFailed'));
            });
        },

        refreshFeeds: (options?: { isBootstrap?: boolean }) => {
          clearRefreshFallback();
          set(
            {
              isRefreshing: true,
              isBootstrapping: options?.isBootstrap ?? false,
              lastRefreshNewCount: null,
              error: null,
            },
            undefined,
            'feed/refreshing'
          );
          // The backend returns immediately (fire-and-forget) and broadcasts
          // FeedEvents.NEW_ITEMS when done, which the listener above handles.
          invokeBackend<Record<string, never>, { started: boolean }>(FeedEvents.REFRESH, {})
            .then(() => {
              scheduleRefreshFallback();
            })
            .catch((err: Error) => {
              clearRefreshFallback();
              logger.error('Failed to start feed refresh:', err.message);
              set(
                {
                  isRefreshing: false,
                  isBootstrapping: false,
                  error: err.message,
                },
                undefined,
                'feed/refreshError'
              );
            });
        },

        setCategoryFilter: (category: FeedCategory | 'all') => {
          set(
            { categoryFilter: category, lastRefreshNewCount: null },
            undefined,
            'feed/setCategoryFilter'
          );
          get().fetchItems();
        },

        setLanguageFilter: (language: FeedLanguage | 'all') => {
          set(
            { languageFilter: language, lastRefreshNewCount: null },
            undefined,
            'feed/setLanguageFilter'
          );
          get().fetchItems();
        },

        setSourceFilter: (sourceId: number | null) => {
          set(
            { sourceFilter: sourceId, lastRefreshNewCount: null },
            undefined,
            'feed/setSourceFilter'
          );
          get().fetchItems();
        },

        markAllSeen: () => {
          const now = Date.now();
          if (get().lastVisitedAt === now) return;
          set({ lastVisitedAt: now }, undefined, 'feed/markAllSeen');
          persistLastVisitedAt(now);
        },

        markRead: (id: number) => {
          const current = get().readIds;
          if (current.has(id)) return;

          let next: Set<number>;
          if (current.size >= MAX_READ_IDS) {
            // Drop the oldest entry to stay within the cap.
            const arr = Array.from(current);
            arr.shift();
            arr.push(id);
            next = new Set(arr);
          } else {
            next = new Set(current);
            next.add(id);
          }

          set({ readIds: next }, undefined, 'feed/markRead');
          cacheReadIdsLocally(next);
          persistReadIdsToDb([id]);
        },

        rehydrateReadIds: () => {
          // Restore the durable last-visited stamp (newtab unread baseline). The
          // DB copy survives a reinstall where the localStorage cache wouldn't.
          invokeBackend<Record<string, never>, FeedGetLastVisitedResult>(
            FeedEvents.GET_LAST_VISITED,
            {}
          )
            .then(result => {
              const dbTs = result.lastVisitedAt;
              // Keep whichever stamp is newer so a visit recorded offline this
              // session isn't clobbered by a stale DB value.
              if (dbTs != null && dbTs > get().lastVisitedAt) {
                set({ lastVisitedAt: dbTs }, undefined, 'feed/rehydrateLastVisited');
                lastVisitedStorage.set(dbTs);
              }
            })
            .catch((err: Error) => {
              logger.warn('Failed to rehydrate feed last-visited from DB:', err.message);
            });

          invokeBackend<Record<string, never>, FeedGetReadIdsResult>(FeedEvents.GET_READ_IDS, {})
            .then(result => {
              const dbIds = result.ids ?? [];
              if (dbIds.length === 0) return;

              // Merge DB (durable) with whatever the local cache already had so a
              // read marked while offline this session isn't dropped.
              let merged = new Set(get().readIds);
              for (const id of dbIds) merged.add(id);

              if (merged.size > MAX_READ_IDS) {
                const arr = Array.from(merged);
                merged = new Set(arr.slice(arr.length - MAX_READ_IDS));
              }

              set({ readIds: merged }, undefined, 'feed/rehydrateReadIds');
              cacheReadIdsLocally(merged);
            })
            .catch((err: Error) => {
              logger.warn('Failed to rehydrate feed read-state from DB:', err.message);
            });
        },

        loadArticleContent: (item: FeedItem) => {
          // The feed already shipped a full body, or we have nothing to fetch.
          if (item.contentHtml || !item.url) return;
          // The source opts out of on-demand extraction (SPA/teaser-noisy) —
          // the reader shows the teaser + CTA instead.
          if (!item.sourceSupportsFullContent) return;

          const { articleContent, articleStatus } = get();
          // Already resolved or in flight — don't refetch.
          if (articleContent[item.id] !== undefined) return;
          if (articleStatus[item.id] === 'loading') return;

          set(
            state => ({ articleStatus: { ...state.articleStatus, [item.id]: 'loading' } }),
            undefined,
            'feed/articleLoading'
          );

          invokeBackend<FeedGetArticlePayload, FeedGetArticleResult>(
            FeedEvents.GET_ARTICLE,
            { url: item.url },
            { timeout: ARTICLE_TIMEOUT_MS }
          )
            .then(result => {
              if (result.contentHtml) {
                set(
                  state => {
                    const nextStatus = { ...state.articleStatus };
                    delete nextStatus[item.id];
                    return {
                      articleContent: { ...state.articleContent, [item.id]: result.contentHtml! },
                      articleStatus: nextStatus,
                    };
                  },
                  undefined,
                  'feed/articleReady'
                );
              } else {
                set(
                  state => ({ articleStatus: { ...state.articleStatus, [item.id]: 'error' } }),
                  undefined,
                  'feed/articleEmpty'
                );
              }
            })
            .catch((err: Error) => {
              logger.warn(`Failed to extract article for item ${item.id}:`, err.message);
              set(
                state => ({ articleStatus: { ...state.articleStatus, [item.id]: 'error' } }),
                undefined,
                'feed/articleError'
              );
            });
        },

        markAllRead: () => {
          const { readIds, items } = get();
          if (items.length === 0) return;

          // Track which ids are newly read so only those hit the DB.
          const newlyRead: number[] = [];
          let next = new Set(readIds);
          for (const item of items) {
            if (!next.has(item.id)) {
              next.add(item.id);
              newlyRead.push(item.id);
            }
          }

          if (newlyRead.length === 0) return; // no change

          if (next.size > MAX_READ_IDS) {
            // Truncate oldest entries to stay within cap.
            const arr = Array.from(next);
            next = new Set(arr.slice(arr.length - MAX_READ_IDS));
          }

          set({ readIds: next }, undefined, 'feed/markAllRead');
          cacheReadIdsLocally(next);
          persistReadIdsToDb(newlyRead);
        },

        toggleSource: (id: number, enabled: boolean) => {
          // Optimistic update
          set(
            state => ({
              sources: state.sources.map(s => (s.id === id ? { ...s, enabled } : s)),
            }),
            undefined,
            'feed/toggleSourceOptimistic'
          );

          invokeBackend(FeedEvents.TOGGLE_SOURCE, { id, enabled }).catch((err: Error) => {
            logger.error('Failed to toggle source:', err.message);
            // Revert on error
            get().fetchSources();
          });
        },

        initListeners,
        cleanupListeners,
      };
    },
    { name: 'feed' }
  )
);

/**
 * Memoized selector that returns items filtered by category, language, and source.
 * Provides instant client-side filtering for cached items while the server
 * re-fetches with the new filters.
 */
type FeedFilterState = Pick<
  FeedState,
  'items' | 'categoryFilter' | 'languageFilter' | 'sourceFilter'
>;

export const getFilteredItems = createFilteredListSelector<FeedItem, FeedFilterState>({
  selectItems: state => state.items,
  matchesFilter: ({ categoryFilter, languageFilter, sourceFilter }) => {
    // When no filter is active, return null so the source array reference is
    // preserved untouched (instant client-side filtering, stable identity).
    if (categoryFilter === 'all' && languageFilter === 'all' && sourceFilter === null) {
      return null;
    }
    return item =>
      (categoryFilter === 'all' || item.sourceCategory === categoryFilter) &&
      (languageFilter === 'all' || item.sourceLanguage === languageFilter) &&
      (sourceFilter === null || item.feedSourceId === sourceFilter);
  },
});
