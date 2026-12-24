import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleEvents, type AiringAnime } from '@shiroani/shared';
import { invokeBackend } from '@/lib/backend';
import { useScheduleStore } from '../useScheduleStore';

vi.mock('@/lib/backend', () => ({
  invokeBackend: vi.fn(),
  onBackendEvent: vi.fn(() => () => {}),
}));

const invoke = vi.mocked(invokeBackend);
const ENTRY = { id: 1 } as AiringAnime;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('useScheduleStore', () => {
  beforeEach(() => {
    invoke.mockReset();
    useScheduleStore.setState({ schedule: {}, isLoading: false, error: null });
  });

  it('renders a daily schedule from the response alone', async () => {
    invoke.mockResolvedValue({ date: '2026-11-02', entries: [ENTRY] });

    useScheduleStore.getState().fetchDaily('2026-11-02');
    expect(useScheduleStore.getState().isLoading).toBe(true);
    await flush();

    const state = useScheduleStore.getState();
    expect(invoke.mock.calls[0][0]).toBe(ScheduleEvents.GET_DAILY);
    expect(state.schedule['2026-11-02']).toEqual([ENTRY]);
    expect(state.isLoading).toBe(false);
  });

  it('merges a weekly schedule from the response into the cached days', async () => {
    useScheduleStore.setState({ schedule: { '2026-10-01': [ENTRY] } });
    invoke.mockResolvedValue({ schedule: { '2026-11-02': [ENTRY] } });

    useScheduleStore.getState().fetchWeekly('2026-11-02');
    await flush();

    expect(Object.keys(useScheduleStore.getState().schedule).sort()).toEqual([
      '2026-10-01',
      '2026-11-02',
    ]);
  });

  it('keeps cached days and reports the error when a fetch fails', async () => {
    useScheduleStore.setState({ schedule: { '2026-11-02': [ENTRY] } });
    invoke.mockRejectedValue(new Error('offline'));

    useScheduleStore.getState().fetchDaily('2026-11-02');
    await flush();

    const state = useScheduleStore.getState();
    expect(state.schedule['2026-11-02']).toEqual([ENTRY]);
    expect(state.error).toBe('offline');
    expect(state.isLoading).toBe(false);
  });

  it('clears an earlier error once a fetch succeeds, since the view shows the error first', async () => {
    useScheduleStore.setState({ error: 'offline' });
    invoke.mockResolvedValue({ date: '2026-11-02', entries: [] });

    useScheduleStore.getState().fetchDaily('2026-11-02');
    await flush();

    expect(useScheduleStore.getState().error).toBeNull();
  });

  it('waits longer than the default timeout, because AniList retries can take over a minute', () => {
    invoke.mockResolvedValue({ schedule: {} });

    useScheduleStore.getState().fetchWeekly('2026-11-02');

    expect(invoke.mock.calls[0][2]?.timeout).toBeGreaterThanOrEqual(74_000);
  });

  describe('refreshAfterResume', () => {
    const DAY = '2026-11-02';

    beforeEach(() => {
      useScheduleStore.setState({ selectedDay: DAY, viewMode: 'daily' });
    });

    it.each(['daily', 'weekly', 'timetable'] as const)(
      'keeps the cached %s view on screen while loading and when offline',
      async viewMode => {
        useScheduleStore.setState({ viewMode, schedule: { [DAY]: [ENTRY] } });
        invoke.mockRejectedValue(new Error('offline'));

        useScheduleStore.getState().refreshAfterResume();
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(useScheduleStore.getState().isLoading).toBe(false);
        await flush();

        const state = useScheduleStore.getState();
        expect(state.schedule[DAY]).toEqual([ENTRY]);
        expect(state.error).toBeNull();
      }
    );

    it('replaces the cached day once new data arrives', async () => {
      const fresh = { id: 2 } as AiringAnime;
      useScheduleStore.setState({ schedule: { [DAY]: [ENTRY] } });
      invoke.mockResolvedValue({ date: DAY, entries: [fresh] });

      useScheduleStore.getState().refreshAfterResume();
      await flush();

      expect(useScheduleStore.getState().schedule[DAY]).toEqual([fresh]);
    });

    it('shows loading and the error when there is nothing cached to keep', async () => {
      invoke.mockRejectedValue(new Error('offline'));

      useScheduleStore.getState().refreshAfterResume();
      expect(useScheduleStore.getState().isLoading).toBe(true);
      await flush();

      expect(useScheduleStore.getState().error).toBe('offline');
      expect(useScheduleStore.getState().isLoading).toBe(false);
    });

    it.each([
      ['daily', { date: DAY, entries: [ENTRY] }],
      ['weekly', { schedule: { [DAY]: [ENTRY] } }],
    ] as const)('keeps the error of a day opened meanwhile (%s)', async (viewMode, response) => {
      useScheduleStore.setState({ viewMode, schedule: { [DAY]: [ENTRY] } });
      let finishRefresh = (_: unknown) => {};
      invoke.mockReturnValueOnce(new Promise(resolve => (finishRefresh = resolve)));
      invoke.mockRejectedValueOnce(new Error('offline'));

      useScheduleStore.getState().refreshAfterResume();
      useScheduleStore.getState().selectDay('2026-11-20');
      await flush();
      finishRefresh(response);
      await flush();

      expect(useScheduleStore.getState().error).toBe('offline');
    });

    it('does not end the loading state of a day the user opened meanwhile', async () => {
      useScheduleStore.setState({ schedule: { [DAY]: [ENTRY] } });
      invoke.mockResolvedValueOnce({ date: DAY, entries: [ENTRY] });
      invoke.mockReturnValueOnce(new Promise(() => {}));

      useScheduleStore.getState().refreshAfterResume();
      useScheduleStore.getState().selectDay('2026-11-03');
      await flush();

      expect(useScheduleStore.getState().isLoading).toBe(true);
    });
  });
});
