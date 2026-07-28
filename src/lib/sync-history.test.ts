/// <reference types="jest" />

import { Platform } from 'react-native';

import { recordDeviceSyncEvent } from '@/data/repository';

import { deviceSyncPeerLabel, recordDeviceSync } from './sync-history';

jest.mock('@/data/repository', () => ({ recordDeviceSyncEvent: jest.fn(() => Promise.resolve()) }));

const mockedRecord = recordDeviceSyncEvent as jest.MockedFunction<typeof recordDeviceSyncEvent>;

const snapshot = (people: number, circles: number, touchpoints: number) => ({
  people: new Array(people).fill({}),
  circles: new Array(circles).fill({}),
  touchpoints: new Array(touchpoints).fill({}),
});

describe('recordDeviceSync', () => {
  beforeEach(() => {
    mockedRecord.mockReset();
    mockedRecord.mockResolvedValue(undefined);
  });

  it('should log the sync as deltas between the pre-merge snapshot and the applied union', async () => {
    await recordDeviceSync(snapshot(4214, 8, 5142), snapshot(4215, 8, 5787), 'your Mac');

    expect(mockedRecord).toHaveBeenCalledTimes(1);
    expect(mockedRecord).toHaveBeenCalledWith({
      peopleAdded: 1,
      circlesAdded: 0,
      touchpointsAdded: 645,
      peerLabel: 'your Mac',
    });
  });

  it('should still log a sync that changed nothing, so the history records that it ran', async () => {
    await recordDeviceSync(snapshot(10, 8, 20), snapshot(10, 8, 20), 'your phone');

    const [entry] = mockedRecord.mock.calls[0];

    expect(entry).toMatchObject({ peopleAdded: 0, circlesAdded: 0, touchpointsAdded: 0 });
  });

  it('should record a negative delta rather than clamping it when the union absorbed duplicates', async () => {
    await recordDeviceSync(snapshot(10, 8, 20), snapshot(9, 8, 20), 'your Mac');

    const [entry] = mockedRecord.mock.calls[0];

    expect(entry.peopleAdded).toBe(-1);
  });

  it('should treat missing tables on either snapshot as zero rows instead of throwing', async () => {
    await recordDeviceSync({ people: [{}] }, { people: [{}, {}] }, 'your Mac');

    const [entry] = mockedRecord.mock.calls[0];

    expect(entry).toMatchObject({ peopleAdded: 1, circlesAdded: 0, touchpointsAdded: 0 });
  });

  it('should contain a logging failure so it can never disturb the already-committed sync', async () => {
    mockedRecord.mockRejectedValue(new Error('database is locked'));

    const settled = await recordDeviceSync(snapshot(1, 1, 1), snapshot(2, 1, 1), 'your Mac').then(
      () => 'resolved',
      () => 'rejected',
    );

    expect(settled).toBe('resolved');
    expect(mockedRecord).toHaveBeenCalledTimes(1);
  });
});

describe('deviceSyncPeerLabel', () => {
  const realOS = Platform.OS;

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: realOS, configurable: true });
  });

  it('should name the Mac as the peer when the sync ran on the phone', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    const label = deviceSyncPeerLabel();

    expect(label).toBe('your Mac');
  });

  it('should name the phone as the peer when the sync ran in the desktop app view', () => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });

    const label = deviceSyncPeerLabel();

    expect(label).toBe('your phone');
  });
});
