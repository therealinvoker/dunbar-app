/// <reference types="jest" />
// The scheduler pulls in the repository (SQLite-backed) at load time, which has
// no native binding under Jest — stub the db like the repository tests do.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Toggle the relay gate per-test: dormant (default) exercises the safe no-op.
let mockConfigured = false;
jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://thedunbar.app',
  isSharedCircleRelayConfigured: () => mockConfigured,
}));

const mockListSharedCircles = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircles: (...args: unknown[]) => mockListSharedCircles(...args),
}));

const mockPullAndApply = jest.fn();
jest.mock('@/lib/shared-circles/sync', () => ({
  pullAndApply: (...args: unknown[]) => mockPullAndApply(...args),
}));

const mockFlush = jest.fn();
jest.mock('@/lib/shared-circles/outbox', () => ({
  flushPendingOps: (...args: unknown[]) => mockFlush(...args),
}));

import {
  pullSharedCircles,
  SHARED_CIRCLE_POLL_INTERVAL_MS,
  startSharedCirclePolling,
} from './scheduler';

describe('pullSharedCircles', () => {
  beforeEach(() => {
    mockConfigured = false;
    mockListSharedCircles.mockReset().mockResolvedValue([]);
    mockPullAndApply.mockReset().mockResolvedValue(0);
    mockFlush.mockReset().mockResolvedValue(0);
  });

  it('should no-op without listing circles when the relay is dormant', async () => {
    const applied = await pullSharedCircles();

    expect(applied).toBe(0);
    expect(mockListSharedCircles).not.toHaveBeenCalled();
    expect(mockPullAndApply).not.toHaveBeenCalled();
    expect(mockFlush).not.toHaveBeenCalled();
  });

  // The pass used to PULL ONLY, which is what made a change written while
  // offline silently permanent: nothing ever re-attempted its publish.
  it('should flush each circle’s unsent ops before pulling it', async () => {
    mockConfigured = true;
    mockListSharedCircles.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
    const order: string[] = [];
    mockFlush.mockImplementation(async (id: string) => {
      order.push(`flush:${id}`);
      return 0;
    });
    mockPullAndApply.mockImplementation(async (id: string) => {
      order.push(`pull:${id}`);
      return 0;
    });

    await pullSharedCircles();

    expect(order).toEqual(['flush:c1', 'pull:c1', 'flush:c2', 'pull:c2']);
  });

  it('should pull every joined circle and sum the applied ops when configured', async () => {
    mockConfigured = true;
    mockListSharedCircles.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }]);
    mockPullAndApply.mockResolvedValueOnce(2).mockResolvedValueOnce(0).mockResolvedValueOnce(3);

    const applied = await pullSharedCircles();

    expect(applied).toBe(5);
    expect(mockPullAndApply).toHaveBeenCalledTimes(3);
    expect(mockPullAndApply).toHaveBeenNthCalledWith(1, 'c1');
    expect(mockPullAndApply).toHaveBeenNthCalledWith(3, 'c3');
  });

  it('should swallow a repository failure and resolve 0', async () => {
    mockConfigured = true;
    mockListSharedCircles.mockRejectedValue(new Error('no db'));

    const applied = await pullSharedCircles();

    expect(applied).toBe(0);
  });
});

describe('startSharedCirclePolling (re-pull while the app stays open)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should re-invoke the pull on each interval so a peer’s contribution lands without a foreground cycle', () => {
    // Regression: the pull was only called from the foreground battery (mount +
    // background→active) and from the shared-circle drawer. On desktop the
    // window stays focused for hours, so that transition never fires and a
    // contact a peer added never reached the board. The interval closes that gap.
    const poll = jest.fn().mockResolvedValue(0);

    const stop = startSharedCirclePolling(SHARED_CIRCLE_POLL_INTERVAL_MS, poll);
    expect(poll).not.toHaveBeenCalled();

    jest.advanceTimersByTime(SHARED_CIRCLE_POLL_INTERVAL_MS);
    expect(poll).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(SHARED_CIRCLE_POLL_INTERVAL_MS * 2);
    expect(poll).toHaveBeenCalledTimes(3);

    stop();
  });

  it('should stop polling once the returned cleanup runs', () => {
    const poll = jest.fn().mockResolvedValue(0);

    const stop = startSharedCirclePolling(SHARED_CIRCLE_POLL_INTERVAL_MS, poll);
    jest.advanceTimersByTime(SHARED_CIRCLE_POLL_INTERVAL_MS);
    expect(poll).toHaveBeenCalledTimes(1);

    stop();
    jest.advanceTimersByTime(SHARED_CIRCLE_POLL_INTERVAL_MS * 5);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});
