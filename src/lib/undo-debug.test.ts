/// <reference types="jest" />

// TEMPORARY (Circles undo diagnostic): guards the LAN forwarder that streams the
// shared diagnostic buffer to the laptop log server. The contracts that matter:
// (1) new activity is batched and POSTed to DEBUG_LOG_URL with the Expo Update ID
//     and the current counter snapshot, and
// (2) the forwarder is truly fire-and-forget — a rejecting `fetch` never throws.
// The on-device HUD was removed, so this replaces `UndoDebugHud.test.tsx` as the
// suite that keeps the diagnostic honest.

import {
  DEBUG_LOG_URL,
  __setForwardingEnabledForTests,
  getUndoDebugCounters,
  getUndoDebugEvents,
  isJsStall,
  jsStallLateness,
  noteCommit,
  noteRepoWrite,
} from './undo-debug';

// `expo-updates` accessors are driven through these mock-prefixed lets; the
// getters keep the reads lazy so the hoisted mock factory has no
// temporal-dead-zone issue when it is created during module import.
let mockUpdateId: string | null = 'update-abc-123';
let mockChannel: string | null = 'production';
let mockRuntimeVersion: string | null = '1.3.1';
jest.mock('expo-updates', () => ({
  get updateId() {
    return mockUpdateId;
  },
  get channel() {
    return mockChannel;
  },
  get runtimeVersion() {
    return mockRuntimeVersion;
  },
}));

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };

/** Every record POSTed to the debug sink this test run, decoded from the fetch body. */
function postedRecords(fetchMock: jest.Mock): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url]) => url === DEBUG_LOG_URL)
    .map(([, init]) => JSON.parse((init as FetchInit).body ?? 'null'));
}

describe('undo-debug LAN forwarder', () => {
  let fetchMock: jest.Mock;
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    mockUpdateId = 'update-abc-123';
    mockChannel = 'production';
    mockRuntimeVersion = '1.3.1';
    fetchMock = jest.fn(() => Promise.resolve({ ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;
    // Opt this suite into the real flush path (production gating disables it under Jest).
    __setForwardingEnabledForTests(true);
  });

  afterEach(() => {
    __setForwardingEnabledForTests(false);
    jest.clearAllTimers();
    jest.useRealTimers();
    global.fetch = realFetch;
  });

  it('POSTs a batch with the Update ID and the counter snapshot after the flush interval', () => {
    noteRepoWrite('setCircleQuiet', 'abcd1234', 'inner');
    noteCommit('abcd1234', 'inner', false);

    // Nothing is batched yet — only the synchronous session-start line has gone out.
    jest.advanceTimersByTime(700);

    const records = postedRecords(fetchMock);
    const batch = records.find((r) => 'counters' in r);
    expect(batch).toBeDefined();

    // Every payload confirms the running build.
    expect(batch!.updateId).toBe('update-abc-123');
    expect(batch!.channel).toBe('production');
    expect(batch!.runtimeVersion).toBe('1.3.1');

    // The batch carries the live counter snapshot and the lines noted this window.
    const snapshot = getUndoDebugCounters();
    expect(batch!.counters).toMatchObject({
      setCircleQuiet: snapshot.setCircleQuiet,
      commits: snapshot.commits,
    });
    expect(Array.isArray(batch!.lines)).toBe(true);
    expect((batch!.lines as string[]).some((line) => line.startsWith('COMMIT'))).toBe(true);
  });

  it('emits a one-time session-start record that names the build before any batch', () => {
    noteCommit('feed0001', 'middle', false);

    const first = postedRecords(fetchMock)[0];
    expect(first).toMatchObject({
      type: 'session-start',
      updateId: 'update-abc-123',
      channel: 'production',
      runtimeVersion: '1.3.1',
    });
    // Session-start fires synchronously on first activity, before the timer.
    expect(first.platform).toBeDefined();
  });

  it('coalesces a burst of activity into a single batch POST', () => {
    for (let i = 0; i < 12; i += 1) noteRepoWrite('setCircleQuiet', `id${i}`, 'inner');

    jest.advanceTimersByTime(700);

    const batches = postedRecords(fetchMock).filter((r) => 'counters' in r);
    expect(batches).toHaveLength(1);
  });

  it('never throws when fetch rejects (server down / off-LAN)', () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));

    expect(() => {
      noteCommit('dead0001', 'inner', false);
      jest.advanceTimersByTime(700);
    }).not.toThrow();
  });

  it('sends no network traffic when forwarding is disabled', () => {
    __setForwardingEnabledForTests(false);

    noteCommit('cafe0001', 'inner', false);
    jest.advanceTimersByTime(700);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  // A batch's own `at` is only the moment it was POSTed, so without these stamps a
  // window containing a multi-second stall recorded its length nowhere — every
  // line in it collapsed to one timestamp. This is what lets the log show WHICH
  // two adjacent lines a stall falls between.
  it('stamps each forwarded line so a batch says when its lines happened, not just which window', () => {
    const start = Date.now();
    noteRepoWrite('setCircle', 'abcd1234', 'inner');
    jest.setSystemTime(start + 1500);
    noteCommit('abcd1234', 'inner', false);

    jest.advanceTimersByTime(700);

    const batch = postedRecords(fetchMock).find((r) => 'counters' in r);
    const lines = batch!.lines as string[];
    const lineAt = batch!.lineAt as number[];

    // Index-aligned with `lines`, so a stamp can always be read off a line.
    expect(lineAt).toHaveLength(lines.length);
    const write = lineAt[lines.findIndex((l) => l.startsWith('sc '))];
    const commit = lineAt[lines.findIndex((l) => l.startsWith('COMMIT'))];
    expect(commit - write).toBe(1500);
  });
});

// The blind spot these cover: every other PERF probe times a chunk of work someone
// already suspected, so time spent anywhere unmeasured was invisible. A timer that
// should tick evenly can only fall behind when the JS thread was busy elsewhere,
// which makes its lateness a direct read of a stall no matter what caused it.
describe('undo-debug JS-thread stall watchdog', () => {
  it('reports lateness as the time the thread owed a tick, and never a negative stall', () => {
    // A punctual tick (exactly one interval later) owes nothing.
    expect(jsStallLateness(1_000, 1_250)).toBe(0);
    // A tick that ran 3s after the last one spent 2.75s of that elsewhere.
    expect(jsStallLateness(1_000, 4_000)).toBe(2_750);
    // Timers never fire early; a clock adjustment must not read as a stall.
    expect(jsStallLateness(1_000, 900)).toBe(0);
  });

  it('treats ordinary jitter as fine and a dropped stretch of frames as a stall', () => {
    expect(isJsStall(0)).toBe(false);
    expect(isJsStall(399)).toBe(false);
    expect(isJsStall(400)).toBe(true);
    expect(isJsStall(2_500)).toBe(true);
  });

  it('logs a PERF jsblock line when the thread starves the watchdog', () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(() => Promise.resolve({ ok: true }));
    const realFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    __setForwardingEnabledForTests(true);

    // Any activity arms the watchdog; it stamps its baseline as it starts.
    noteCommit('beef0001', 'inner', false);

    // The thread disappears for 3s: the wall clock moves on while the timer queue
    // stands still, exactly as it does when a render cascade blocks the thread.
    jest.setSystemTime(Date.now() + 3_000);
    jest.advanceTimersByTime(250);

    const lines = getUndoDebugEvents().map((e) => e.line);
    expect(lines).toContain('PERF jsblock 3000ms');

    __setForwardingEnabledForTests(false);
    jest.clearAllTimers();
    jest.useRealTimers();
    global.fetch = realFetch;
  });
});
