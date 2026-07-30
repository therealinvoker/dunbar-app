/// <reference types="jest" />
import { getPerson } from '@/data/repository';
import { getSharedCircleContribution } from '@/data/shared-circles';
import {
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';

import { applyDragShareActions, decideDragShareActions } from './auto-share';

jest.mock('@/data/repository', () => ({ getPerson: jest.fn() }));
jest.mock('@/data/shared-circles', () => ({ getSharedCircleContribution: jest.fn() }));
jest.mock('@/lib/shared-circles/contributions', () => ({
  ...jest.requireActual('@/lib/shared-circles/contributions'),
  saveSharedContribution: jest.fn(),
  withdrawSharedContribution: jest.fn(),
}));
jest.mock('@/lib/shared-circles/crypto', () => ({ getOrCreateParticipantIdentity: jest.fn() }));

const mockGetPerson = getPerson as jest.Mock;
const mockGetContribution = getSharedCircleContribution as jest.Mock;
const mockSave = saveSharedContribution as jest.Mock;
const mockWithdraw = withdrawSharedContribution as jest.Mock;
const mockIdentity = getOrCreateParticipantIdentity as jest.Mock;

/** A local→shared mapping matching the `shared_circle_for:<key>` settings. */
const lookup =
  (map: Record<string, string>) =>
  (key: string): string | undefined =>
    map[key];

describe('decideDragShareActions', () => {
  it('should contribute when dropping into a shared circle', () => {
    const actions = decideDragShareActions({
      fromKey: 'inner',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({ contribute: 'sc-1' });
  });

  it('should do nothing when dropping into a non-shared circle', () => {
    const actions = decideDragShareActions({
      fromKey: 'inner',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({}),
    });

    expect(actions).toEqual({});
  });

  it('should withdraw when dragging out of a shared circle into a non-shared one', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'outer',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({ withdraw: 'sc-1' });
  });

  it('should do nothing when both endpoints are the SAME shared pool', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'inner',
      sharedCircleIdForKey: lookup({ middle: 'sc-1', inner: 'sc-1' }),
    });

    expect(actions).toEqual({});
  });

  it('should both withdraw and contribute when moving between two shared pools', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'inner',
      sharedCircleIdForKey: lookup({ middle: 'sc-1', inner: 'sc-2' }),
    });

    expect(actions).toEqual({ withdraw: 'sc-1', contribute: 'sc-2' });
  });

  it('should do nothing for a no-op move to the same key', () => {
    const actions = decideDragShareActions({
      fromKey: 'middle',
      toKey: 'middle',
      sharedCircleIdForKey: lookup({ middle: 'sc-1' }),
    });

    expect(actions).toEqual({});
  });
});

describe('applyDragShareActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIdentity.mockResolvedValue({ participantId: 'p-me' });
    mockGetPerson.mockResolvedValue({ id: 'x', name: 'Ada', phone: '555', email: 'a@b.c' });
    mockGetContribution.mockResolvedValue(null);
  });

  it('should save a contribution when contributing a not-yet-shared contact', async () => {
    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0];
    expect(circleId).toBe('sc-1');
    expect(change).toMatchObject({ localContribId: 'x', name: 'Ada', phone: '555', email: 'a@b.c' });
  });

  it('should be idempotent — skip save when a live contribution already exists', async () => {
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 0, name: 'Ada' });

    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).not.toHaveBeenCalled();
  });

  it('should re-contribute when the existing contribution was withdrawn (tombstoned)', async () => {
    mockGetContribution.mockResolvedValue({ id: 'p-me:x', deleted: 1, name: 'Ada' });

    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it('should withdraw the owner contribution on drag-out', async () => {
    await applyDragShareActions({ withdraw: 'sc-1' }, 'x', 2000);

    expect(mockWithdraw).toHaveBeenCalledWith('sc-1', 'x', 2000);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('should be inert (no write, no throw) without a device identity / db', async () => {
    mockIdentity.mockResolvedValue(null);

    await applyDragShareActions({ contribute: 'sc-1' }, 'x', 1000);

    expect(mockSave).not.toHaveBeenCalled();
  });
});
