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
});
