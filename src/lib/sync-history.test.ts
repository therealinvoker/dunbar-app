/// <reference types="jest" />
import { Platform } from 'react-native';

import { deviceSyncPeerLabel, recordDeviceSync } from './sync-history';

// The recorder's job is to turn the pre-merge/merged snapshot pair into ONE `import_events` row via the
// repository. Mock that write so these tests assert the exact row payload it produces (the row that then
// lives in the DB a peer serves / hydrates), without needing a real SQLite handle under Jest.
const mockRecordDeviceSyncEvent = jest.fn<Promise<void>, [Record<string, unknown>]>(() =>
  Promise.resolve(),
);
jest.mock('@/data/repository', () => ({
  recordDeviceSyncEvent: (arg: Record<string, unknown>) => mockRecordDeviceSyncEvent(arg),
}));

/** A countable snapshot with the given per-table row counts. */
const snapshot = (people: number, circles: number, touchpoints: number) => ({
  people: new Array(people).fill({}),
  circles: new Array(circles).fill({}),
  touchpoints: new Array(touchpoints).fill({}),
});

describe('recordDeviceSync', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    mockRecordDeviceSyncEvent.mockClear();
    mockRecordDeviceSyncEvent.mockResolvedValue(undefined);
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should write one import_events row with the after-minus-before deltas', async () => {
    Platform.OS = 'ios';
    const before = snapshot(4214, 8, 5142);
    const after = snapshot(4215, 8, 5787);

    await recordDeviceSync(before, after);

    const [payload] = mockRecordDeviceSyncEvent.mock.calls[0];

    expect(mockRecordDeviceSyncEvent).toHaveBeenCalledTimes(1);
    expect(payload).toEqual({
      peopleAdded: 1,
      circlesAdded: 0,
      touchpointsAdded: 645,
      peerLabel: 'your Mac',
    });
  });

  it('should default the peer label from the platform (web → your phone)', async () => {
    Platform.OS = 'web';
    const before = snapshot(1, 1, 1);
    const after = snapshot(2, 1, 3);

    await recordDeviceSync(before, after);

    const [payload] = mockRecordDeviceSyncEvent.mock.calls[0];

    expect(payload.peerLabel).toBe('your phone');
  });

  it('should honour an explicit peer label over the platform default', async () => {
    Platform.OS = 'ios';
    const before = snapshot(0, 0, 0);
    const after = snapshot(0, 0, 0);

    await recordDeviceSync(before, after, 'your other device');

    const [payload] = mockRecordDeviceSyncEvent.mock.calls[0];

    expect(payload.peerLabel).toBe('your other device');
  });

  it('should record honest negative deltas when a union absorbed local duplicates', async () => {
    Platform.OS = 'ios';
    const before = snapshot(10, 4, 100);
    const after = snapshot(8, 4, 100);

    await recordDeviceSync(before, after);

    const [payload] = mockRecordDeviceSyncEvent.mock.calls[0];

    expect(payload.peopleAdded).toBe(-2);
  });

  it('should treat missing snapshots as zero counts rather than throwing', async () => {
    Platform.OS = 'ios';

    await recordDeviceSync(null, snapshot(3, 0, 0));

    const [payload] = mockRecordDeviceSyncEvent.mock.calls[0];

    expect(payload.peopleAdded).toBe(3);
  });

  it('should never reject when the underlying write fails (logging is not the sync)', async () => {
    mockRecordDeviceSyncEvent.mockRejectedValue(new Error('DB write exploded'));

    const result = await recordDeviceSync(snapshot(1, 1, 1), snapshot(2, 1, 1)).then(
      () => 'resolved',
      () => 'rejected',
    );

    expect(result).toBe('resolved');
  });
});

describe('deviceSyncPeerLabel', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should read as "your phone" on the desktop app view (web)', () => {
    Platform.OS = 'web';

    const label = deviceSyncPeerLabel();

    expect(label).toBe('your phone');
  });

  it('should read as "your Mac" on the phone (native)', () => {
    Platform.OS = 'ios';

    const label = deviceSyncPeerLabel();

    expect(label).toBe('your Mac');
  });
});
