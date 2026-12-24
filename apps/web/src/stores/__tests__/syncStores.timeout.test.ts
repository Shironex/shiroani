import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeBackend, onBackendEvent } from '@/lib/backend';
import { useAniListSyncStore } from '../useAniListSyncStore';
import { useMalSyncStore } from '../useMalSyncStore';

vi.mock('@/lib/backend', () => ({
  invokeBackend: vi.fn(),
  onBackendEvent: vi.fn(() => () => {}),
}));

const TWENTY_MINUTES_MS = 1_200_000;
/** Viewer, read and write requests, each up to about 74 s with retries and backoff. */
const SLOWEST_ENTRY_SYNC_MS = 222_000;

describe.each([
  ['AniList', useAniListSyncStore, 'anilist-sync:run', 'anilist-sync:progress'],
  ['MAL', useMalSyncStore, 'mal-sync:run', 'mal-sync:progress'],
] as const)('%s sync', (_name, store, channel, progressChannel) => {
  beforeEach(() => {
    vi.mocked(invokeBackend).mockReset();
    vi.mocked(onBackendEvent).mockClear();
    vi.mocked(invokeBackend).mockResolvedValue({ imported: 0 });
  });

  it('keeps the 20 minute timeout and listens for progress', async () => {
    await store.getState().sync({ direction: 'two-way' });

    expect(invokeBackend).toHaveBeenCalledWith(
      channel,
      { direction: 'two-way' },
      { timeout: TWENTY_MINUTES_MS }
    );
    expect(vi.mocked(onBackendEvent).mock.calls[0][0]).toBe(progressChannel);
  });

  it('waits for a slow single entry instead of reporting a failure', async () => {
    await store.getState().syncEntry(1, 'auto');

    const [, payload, options] = vi.mocked(invokeBackend).mock.calls[0];
    expect(payload).toEqual({ localId: 1, direction: 'auto' });
    expect(options?.timeout).toBeGreaterThanOrEqual(SLOWEST_ENTRY_SYNC_MS);
  });
});
