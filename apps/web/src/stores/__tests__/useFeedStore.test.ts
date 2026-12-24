import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedEvents, type FeedItem } from '@shiroani/shared';

const { invokeBackend } = vi.hoisted(() => ({
  invokeBackend: vi.fn(),
}));

vi.mock('@/lib/backend', () => ({
  invokeBackend,
  onBackendEvent: vi.fn(() => () => {}),
}));

import { useFeedStore } from '../useFeedStore';

function resetFeedState() {
  useFeedStore.setState({
    items: [],
    sources: [],
    total: 0,
    hasMore: false,
    categoryFilter: 'all',
    languageFilter: 'all',
    sourceFilter: null,
    isLoading: false,
    isRefreshing: false,
    isBootstrapping: false,
    lastRefreshNewCount: null,
    error: null,
  });
}

describe('useFeedStore', () => {
  beforeEach(() => {
    resetFeedState();
    invokeBackend.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('falls back to a direct fetch when refresh completion is never broadcast', async () => {
    vi.useFakeTimers();

    invokeBackend.mockImplementation((event: string) => {
      if (event === FeedEvents.REFRESH) {
        return Promise.resolve({ started: true });
      }

      if (event === FeedEvents.GET_ITEMS) {
        return Promise.resolve({ items: [], total: 0, hasMore: false });
      }

      throw new Error(`Unexpected event: ${event}`);
    });

    useFeedStore.getState().refreshFeeds({ isBootstrap: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(useFeedStore.getState().isRefreshing).toBe(true);
    expect(useFeedStore.getState().isBootstrapping).toBe(true);

    await vi.advanceTimersByTimeAsync(35_000);
    await Promise.resolve();
    await Promise.resolve();

    expect(useFeedStore.getState().isRefreshing).toBe(false);
    expect(useFeedStore.getState().isBootstrapping).toBe(false);
    expect(invokeBackend).toHaveBeenCalledWith(
      FeedEvents.GET_ITEMS,
      expect.objectContaining({
        category: 'all',
        language: 'all',
        limit: 30,
        offset: 0,
      })
    );
  });

  describe('refreshAfterResume', () => {
    const items = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: i + 1 }) as FeedItem);

    it('reloads the first page', async () => {
      invokeBackend.mockResolvedValue({ items: items(30), total: 90, hasMore: true });
      useFeedStore.setState({ items: items(30) });

      useFeedStore.getState().refreshAfterResume();

      await vi.waitFor(() =>
        expect(invokeBackend.mock.calls.map(([event]) => event)).toContain(FeedEvents.GET_ITEMS)
      );
    });

    it('leaves a list the user has scrolled further into alone', () => {
      useFeedStore.setState({ items: items(60) });

      useFeedStore.getState().refreshAfterResume();

      expect(invokeBackend).not.toHaveBeenCalled();
      expect(useFeedStore.getState().items).toHaveLength(60);
    });
  });

  it('gives article extraction longer than the 12 s page download', () => {
    invokeBackend.mockReturnValue(new Promise(() => {}));

    useFeedStore.getState().loadArticleContent({
      id: 1,
      url: 'https://example.com/a',
      sourceSupportsFullContent: true,
    } as FeedItem);

    expect(invokeBackend.mock.calls[0][0]).toBe(FeedEvents.GET_ARTICLE);
    expect(invokeBackend.mock.calls[0][2]?.timeout).toBeGreaterThan(12_000);
  });
});
