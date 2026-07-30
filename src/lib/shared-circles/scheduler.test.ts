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

import { pullSharedCircles } from './scheduler';

describe('pullSharedCircles', () => {
  beforeEach(() => {
    mockConfigured = false;
    mockListSharedCircles.mockReset().mockResolvedValue([]);
    mockPullAndApply.mockReset().mockResolvedValue(0);
  });

  it('should no-op without listing circles when the relay is dormant', async () => {
    const applied = await pullSharedCircles();

    expect(applied).toBe(0);
    expect(mockListSharedCircles).not.toHaveBeenCalled();
    expect(mockPullAndApply).not.toHaveBeenCalled();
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
