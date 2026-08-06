import {
  formatSyncDebug,
  GATE_ARMED,
  GATE_WITHHELD,
  SYNC_DEBUG_HEADER,
  syncDebugHeaders,
  syncDebugValue,
  type SyncDebugFacts,
} from './sync-debug-header';

jest.mock('@/lib/debug-flag', () => ({ isDebugLoggingEnabled: jest.fn(() => true) }));
jest.mock('@/lib/user-data-version-record', () => ({ readUserDataVersionTrace: jest.fn() }));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

const { isDebugLoggingEnabled } = jest.requireMock('@/lib/debug-flag') as {
  isDebugLoggingEnabled: jest.Mock;
};
const { readUserDataVersionTrace } = jest.requireMock('@/lib/user-data-version-record') as {
  readUserDataVersionTrace: jest.Mock;
};
const { Platform } = jest.requireMock('react-native') as { Platform: { OS: string } };

const facts = (overrides: Partial<SyncDebugFacts> = {}): SyncDebugFacts => ({
  foregroundInline: 0,
  foregroundDeferred: 0,
  initInline: 0,
  movers: [],
  probe: { versionBefore: 7, lastMergedVersion: 7, offered: true },
  ...overrides,
});

describe('formatSyncDebug', () => {
  it('should render a clean, armed pass', () => {
    const value = formatSyncDebug(facts());

    expect(value).toBe('fg=0; def=0; init=0; gate=armed; v=7; merged=7');
  });

  it('should name the culprit job and its delta when the gate was withheld', () => {
    const value = formatSyncDebug(
      facts({
        foregroundInline: 2,
        movers: [{ name: 'backfillContactThumbnails', delta: 2 }],
        probe: { versionBefore: 41, lastMergedVersion: 39, offered: false },
      }),
    );

    expect(value).toBe('fg=2; def=0; init=0; gate=withheld; v=41; merged=39; job=backfillContactThumbnails:2');
  });

  it('should report every mover, so two writers are both visible', () => {
    const value = formatSyncDebug(
      facts({
        movers: [
          { name: 'pullSharedCircles', delta: 1 },
          { name: 'autoSyncContacts', delta: 3 },
        ],
      }),
    );

    expect(value).toContain('job=pullSharedCircles:1; job=autoSyncContacts:3');
  });

  it('should distinguish a measured-zero deferred delta from an unmeasured one', () => {
    const measured = formatSyncDebug(facts({ foregroundDeferred: 0 }));
    const unmeasured = formatSyncDebug(facts({ foregroundDeferred: null }));

    expect(measured).toContain('def=0');
    expect(unmeasured).not.toContain('def=');
  });

  it('should surface deferred movement, the signal that suppression leaked', () => {
    const value = formatSyncDebug(facts({ foregroundInline: 0, foregroundDeferred: 4 }));

    expect(value).toContain('fg=0; def=4');
  });

  it('should omit the probe fields entirely when no pass has reached the decision', () => {
    const value = formatSyncDebug(facts({ probe: null }));

    expect(value).toBe('fg=0; def=0; init=0');
  });

  it('should report a missing memo as `merged=none` rather than a blank field', () => {
    const value = formatSyncDebug(
      facts({ probe: { versionBefore: 3, lastMergedVersion: null, offered: false } }),
    );

    expect(value).toContain('merged=none');
  });

  it('should render an empty value when nothing at all has been recorded', () => {
    const value = formatSyncDebug({
      foregroundInline: null,
      foregroundDeferred: null,
      initInline: null,
      movers: [],
      probe: null,
    });

    expect(value).toBe('');
  });

  it('should strip CR/LF from a job name, since the push head is concatenated onto a socket', () => {
    const value = formatSyncDebug(facts({ movers: [{ name: 'bad\r\nInjected: yes', delta: 1 }] }));

    expect(value).toBe('fg=0; def=0; init=0; gate=armed; v=7; merged=7; job=badInjected: yes:1');
  });

  it('should strip separators so a job name cannot forge an extra field', () => {
    const value = formatSyncDebug(facts({ movers: [{ name: 'evil; gate=armed', delta: 1 }] }));

    expect(value).toBe('fg=0; def=0; init=0; gate=armed; v=7; merged=7; job=evil gatearmed:1');
  });

  it('should name the TABLE the counter was advanced for, not only the job that was awaiting', () => {
    // The field that exists because those two disagreed. A calendar-import `settings` write delivered a
    // tick late was reported as `job=syncDailyNudgeFromSettings:2` — a job that performs no write at all —
    // and the fix was hunted in the notification code for a round. The table tally is taken at the change
    // event, so it survives whichever tick delivers it.
    const value = formatSyncDebug(
      facts({
        foregroundInline: 2,
        movers: [{ name: 'syncDailyNudgeFromSettings', delta: 2 }],
        countedTables: { settings: 2 },
      }),
    );

    expect(value).toContain('job=syncDailyNudgeFromSettings:2; tbl=settings:2');
  });

  it('should report every counted table so two writers are both visible', () => {
    const value = formatSyncDebug(facts({ countedTables: { settings: 2, people: 1 } }));

    expect(value).toContain('tbl=settings:2; tbl=people:1');
  });

  it('should omit the table tally when nothing advanced the counter', () => {
    const value = formatSyncDebug(facts({ countedTables: {} }));

    expect(value).not.toContain('tbl=');
  });

  it('should strip separators from a table name too, so it cannot forge an extra field', () => {
    const value = formatSyncDebug(facts({ countedTables: { 'evil; gate=armed': 1 } }));

    expect(value).toContain('tbl=evil gatearmed:1');
  });

  it('should expose the two gate constants the desktop parses', () => {
    expect([GATE_ARMED, GATE_WITHHELD]).toEqual(['armed', 'withheld']);
  });
});

describe('syncDebugHeaders', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isDebugLoggingEnabled.mockReturnValue(true);
    Platform.OS = 'ios';
    readUserDataVersionTrace.mockReturnValue(facts());
  });

  it('should send the header under the debug flag', () => {
    const headers = syncDebugHeaders();

    expect(headers).toEqual({ [SYNC_DEBUG_HEADER]: 'fg=0; def=0; init=0; gate=armed; v=7; merged=7' });
  });

  it('should send NOTHING in a normal production build', () => {
    isDebugLoggingEnabled.mockReturnValue(false);

    const headers = syncDebugHeaders();

    expect(headers).toEqual({});
  });

  it('should send nothing on web, where a non-safelisted header would force a failing CORS preflight', () => {
    Platform.OS = 'web';

    const headers = syncDebugHeaders();

    expect(headers).toEqual({});
  });

  it('should send nothing before anything has been recorded', () => {
    readUserDataVersionTrace.mockReturnValue({
      foregroundInline: null,
      foregroundDeferred: null,
      initInline: null,
      movers: [],
      probe: null,
    });

    const headers = syncDebugHeaders();

    expect(headers).toEqual({});
  });

  it('should never break a sync when the recorder throws', () => {
    readUserDataVersionTrace.mockImplementation(() => {
      throw new Error('boom');
    });

    const value = syncDebugValue();

    expect(value).toBe('');
  });

  it('should gate the raw value too, so the socket push head cannot leak it in production', () => {
    isDebugLoggingEnabled.mockReturnValue(false);

    const value = syncDebugValue();

    expect(value).toBe('');
  });
});
