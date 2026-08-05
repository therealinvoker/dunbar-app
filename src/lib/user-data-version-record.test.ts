import {
  MAX_MOVERS,
  clearVersionMovers,
  readUserDataVersionTrace,
  recordForegroundDeferred,
  recordForegroundInline,
  recordProbeDecision,
  recordVersionMover,
  resetUserDataVersionTraceForTests,
} from './user-data-version-record';

jest.mock('@/lib/debug-flag', () => ({ isDebugLoggingEnabled: jest.fn(() => true) }));

const { isDebugLoggingEnabled } = jest.requireMock('@/lib/debug-flag') as {
  isDebugLoggingEnabled: jest.Mock;
};

describe('user-data-version-record', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isDebugLoggingEnabled.mockReturnValue(true);
    resetUserDataVersionTraceForTests();
  });

  it('should start out with nothing recorded, so the header sends nothing before a pass', () => {
    const { foregroundInline, foregroundDeferred, initInline, movers, probe } = readUserDataVersionTrace();

    expect([foregroundInline, foregroundDeferred, initInline, probe]).toEqual([null, null, null, null]);
    expect(movers).toEqual([]);
  });

  it('should record the probe decision that withheld the digest', () => {
    recordProbeDecision({ versionBefore: 41, lastMergedVersion: 39, offered: false });

    const { probe } = readUserDataVersionTrace();

    expect(probe).toEqual({ versionBefore: 41, lastMergedVersion: 39, offered: false });
  });

  it('should ignore a probe decision when the flag is off, so production records nothing', () => {
    isDebugLoggingEnabled.mockReturnValue(false);

    recordProbeDecision({ versionBefore: 1, lastMergedVersion: 1, offered: true });

    const { probe } = readUserDataVersionTrace();

    expect(probe).toBeNull();
  });

  it('should reset the deferred reading to unmeasured when a new battery reports its inline delta', () => {
    recordForegroundDeferred(9);

    recordForegroundInline(2);

    const { foregroundInline, foregroundDeferred } = readUserDataVersionTrace();

    expect(foregroundInline).toBe(2);
    expect(foregroundDeferred).toBeNull();
  });

  it('should cap the mover list so the header fits a raw-socket request head', () => {
    for (let i = 0; i < MAX_MOVERS + 4; i++) recordVersionMover(`job${i}`, 1);

    const { movers } = readUserDataVersionTrace();

    expect(movers).toHaveLength(MAX_MOVERS);
  });

  it('should clear movers so the header describes only the latest battery', () => {
    recordVersionMover('stale', 1);

    clearVersionMovers();

    const { movers } = readUserDataVersionTrace();

    expect(movers).toEqual([]);
  });
});
