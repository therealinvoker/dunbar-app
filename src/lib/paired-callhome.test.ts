/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Orchestration for the paired call-home. It reads/refreshes the pairing via the raw `expoDb` client
// (real sql.js here) and drives INJECTED side effects (pull / commit / converge / navigate), so it is
// unit-testable without a live desktop. `@/lib/db-handoff` is mocked so importing this module never
// drags the native LAN server / expo-file-system into the Node test.

import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import type { DbSnapshot, MergeResult } from './db-merge';
import { clearPairedDesktop, readPairedDesktop, writePairedDesktop } from './paired-desktop';
import { noteLocalDatabaseReplaced, resetLocalDbGenerationForTests } from './local-db-generation';
import {
  readUnchangedMemoForTests,
  resetUnchangedMemoForTests,
  runPairedCallHome,
  seedMergedDigestForFreshPair,
} from './paired-callhome';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

const mockDb: { client: SqlJsClient | null; drizzle: unknown } = { client: null, drizzle: null };
jest.mock('@/data/db', () => ({
  get expoDb() {
    return mockDb.client;
  },
  get db() {
    return mockDb.drizzle;
  },
  hasDatabase: true,
}));
// Model the store's TWO counters faithfully so the digest short-circuit's dependence on the right one
// can't regress silently: `bumpVersion()` (which `updatePairedDesktopConnection` / the persist-digest
// write call) advances the UI `version` ONLY, exactly like the real bookkeeping path; the USER-DATA
// counter is separate and moves only when a test simulates a real local edit. Keying the short-circuit
// off `version` (the old bug) would let the per-pass bookkeeping write re-dirty it and stop skipping.
// The state lives INSIDE the factory (exposed as `__state`) so `paired-callhome`'s import-time launch
// baseline read runs before any outer `const` is initialised; the suite grabs the same object below.
jest.mock('@/data/store', () => {
  const state = { version: 0, userDataVersion: 0 };
  return {
    __state: state,
    // The launch baseline the cold-start digest hydrate pairs against. A constant in the real store, so
    // it must be present here too or `paired-callhome` would bind `undefined` and never match.
    INITIAL_USER_DATA_VERSION: 0,
    bumpVersion: jest.fn(() => {
      state.version += 1;
    }),
    getVersion: jest.fn(() => state.version),
    getUserDataVersion: jest.fn(() => state.userDataVersion),
    // The watermark reseat's inputs. These tests drive `userDataVersion` by hand rather than through a
    // change listener, so there are no suppression scopes and no events to settle: zero rows written
    // means the reseat can never attribute movement to the pass, which is exactly right here — a
    // hand-moved counter IS a stand-in for a local edit in these cases.
    getSuppressedRowTotal: jest.fn(() => 0),
    whenChangeEventsSettle: jest.fn(() => Promise.resolve()),
  };
});
const mockStore = (jest.requireMock('@/data/store') as { __state: { version: number; userDataVersion: number } })
  .__state;
// Mock the shared toast store so the DEFAULT honest-status notifier can be asserted without a real
// subscriber. Only the default-path tests (which don't inject `onUnreachable`) exercise this.
jest.mock('@/hooks/use-success-toast', () => ({ showInfoPill: jest.fn() }));
// Stub the native wake-lock so importing paired-callhome never drags expo-keep-awake's native module
// into the Node test. Tests inject their own keepAwake/releaseWake spies, so these defaults are inert.
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn(),
}));
// Stub the transport so importing paired-callhome doesn't load the native server; the tests inject
// their own deps, so these defaults are never actually invoked. `jest.mock` is hoisted above the
// imports above by babel-jest, so `paired-callhome` still loads through this stub.
jest.mock('./db-handoff', () => ({
  computeDeviceSync: jest.fn(),
  computeDeviceSyncCached: jest.fn(),
  commitDeviceSync: jest.fn(),
  startFullDbServer: jest.fn(),
  requestPeerConverge: jest.fn(),
  pushFullDbToPeer: jest.fn(),
  // The push gate's relay-row fingerprint. A STABLE value by default, so the gate's snapshot half is what
  // the existing cases exercise; the tests that care about relay delivery drive it through the dep.
  readRelayRowFingerprint: jest.fn(() => 'relay-0'),
}));

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  const client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  mockDb.client = client;
  mockDb.drizzle = drizzle(client as never, { schema });
  mockStore.version = 0;
  mockStore.userDataVersion = 0;
});

// sql.js databases live in ONE emscripten heap shared by every test in the file,
// and it is not grown on demand — leaking a database per case eventually aborts
// the whole run with `Aborted(OOM)` inside an unrelated test, which reads as a
// mystery failure whenever the schema grows.
afterEach(() => {
  mockDb.client?.closeSync();
  mockDb.client = null;
});

const emptySnapshot = (): DbSnapshot => ({
  people: [],
  suppressed: [],
  touchpoints: [],
  circles: [],
  settings: [],
  contactPoints: [],
  relationships: [],
});

const person = (id: string) => ({ id, name: id, circle: 'inner' }) as unknown as DbSnapshot['people'][number];

const emptyStats = {
  peopleLocal: 0,
  peopleRemote: 0,
  peopleMerged: 0,
  peopleAdded: 0,
  peopleImported: 0,
  peopleDeduped: 0,
  suppressedMerged: 0,
  touchpointsMerged: 0,
  notesConcatenated: 0,
  circleDifferences: 0,
  circlesKeptLocal: 0,
  circlesFromRemote: 0,
};

/** Build the injected deps with sensible spies; override per test. */
function makeDeps(overrides: Partial<Parameters<typeof runPairedCallHome>[0]> = {}) {
  return {
    computeSync: jest.fn(),
    // Default the reachability pre-check to REACHABLE, echoing the coords it was asked about, so every
    // existing "the desktop answered" test flows straight through to `computeSync` with the stored
    // coords. Absent-desktop tests override this to resolve null.
    probe: jest.fn(
      async (params: { host: string; port: number | string; token: string }) => ({
        resolved: { host: params.host, port: params.port, token: params.token },
      }),
    ),
    commit: jest.fn(),
    startServer: jest.fn().mockResolvedValue({ host: '10.0.0.9', port: 6000, token: 'ptok', deepLink: null, stop: jest.fn() }),
    requestConverge: jest.fn().mockResolvedValue(true),
    navigateToReview: jest.fn(),
    now: () => 5000,
    scheduleServerStop: jest.fn(),
    // Inject the responsiveness seams so the unit tests stay synchronous and can
    // assert the indicator is raised/cleared around the run without a real timer.
    // Default the pill ON here so the existing chip-mechanism tests exercise the enabled (QR-pairing)
    // path; the production background hook leaves `showSyncPill` false, verified by its own test below.
    showSyncPill: true,
    onSyncStart: jest.fn(),
    onSyncEnd: jest.fn(),
    // Inject the honest-status notifier so tests assert it fires WITHOUT touching the shared toast store.
    onUnreachable: jest.fn(),
    yield: jest.fn().mockResolvedValue(undefined),
    // Inject the converge wake-lock + "keep open" cue seams so tests assert the anti-suspend behavior
    // without touching expo-keep-awake or the shared toast store.
    keepAwake: jest.fn(),
    releaseWake: jest.fn(),
    onConvergeServing: jest.fn(),
    // Default the DURABLE push to "unavailable" (false) so the fallback PULL path is exercised by the
    // existing converge tests; push-success tests override this to resolve true.
    pushDb: jest.fn().mockResolvedValue(false),
    ...overrides,
  } as Parameters<typeof runPairedCallHome>[0] & {
    computeSync: jest.Mock;
    probe: jest.Mock;
    commit: jest.Mock;
    startServer: jest.Mock;
    requestConverge: jest.Mock;
    navigateToReview: jest.Mock;
    onSyncStart: jest.Mock;
    onSyncEnd: jest.Mock;
    onUnreachable: jest.Mock;
    yield: jest.Mock;
    keepAwake: jest.Mock;
    releaseWake: jest.Mock;
    onConvergeServing: jest.Mock;
    pushDb: jest.Mock;
  };
}

/**
 * A `computeSync` stub that behaves like the real `computeDeviceSyncCached` against a desktop with NO
 * digest-probe endpoint: it serves a payload with the given digest and honours the caller's `knownDigest`
 * short-circuit, but only after transferring the body (`skippedTransfer: false`).
 */
function servingDigest(digest: string, result?: Partial<Pick<MergeResult, 'merged' | 'conflicts'>>) {
  return jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    if (opts?.knownDigest === digest) {
      return {
        unchanged: true as const,
        digest,
        resolved: { host: 'h', port: 1, token: 'tok' },
        skippedTransfer: false,
      };
    }
    return {
      unchanged: false as const,
      digest,
      resolved: { host: 'h', port: 1, token: 'tok' },
      result: { merged: result?.merged ?? emptySnapshot(), conflicts: result?.conflicts ?? [], stats: emptyStats },
      remote: emptySnapshot(),
      local: emptySnapshot(),
    };
  });
}

/**
 * As {@link servingDigest}, but modelling a desktop that DOES answer the `/sync-digest.json` probe: a
 * `knownDigest` match is settled from the probe alone, so `transfers` never advances. `transfers` counts
 * every pass that actually pulled the ~23.9MB body, which is the cost this endpoint exists to remove.
 */
function servingDigestWithProbe(digest: string, result?: Partial<Pick<MergeResult, 'merged' | 'conflicts'>>) {
  const transfers = { count: 0 };
  const computeSync = jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    if (opts?.knownDigest === digest) {
      return {
        unchanged: true as const,
        digest,
        resolved: { host: 'h', port: 1, token: 'tok' },
        skippedTransfer: true,
      };
    }
    transfers.count += 1;
    return {
      unchanged: false as const,
      digest,
      resolved: { host: 'h', port: 1, token: 'tok' },
      result: { merged: result?.merged ?? emptySnapshot(), conflicts: result?.conflicts ?? [], stats: emptyStats },
      remote: emptySnapshot(),
      local: emptySnapshot(),
    };
  });
  return { computeSync, transfers };
}

describe('runPairedCallHome — unchanged-payload short-circuit', () => {
  beforeEach(() => {
    resetUnchangedMemoForTests();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  });

  it('should skip the merge entirely when the Mac re-serves a payload we already merged', async () => {
    // The phone calls home on every foreground; an idle Mac serves the identical ~23.9MB body each time.
    // The second pass must recognise it and stop right after the fetch.
    const computeSync = servingDigest('digest-A');

    const first = await runPairedCallHome(makeDeps({ computeSync }));
    const second = await runPairedCallHome(makeDeps({ computeSync }));

    expect(first).toEqual({ status: 'decided', decision: 'noop' });
    expect(second).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
  });

  it('should NOT short-circuit when the payload changed, even after a settled pass', async () => {
    const first = servingDigest('digest-A');
    const changed = servingDigest('digest-B');

    await runPairedCallHome(makeDeps({ computeSync: first }));
    const outcome = await runPairedCallHome(makeDeps({ computeSync: changed }));

    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
  });

  it('should NOT settle the pass as converged when something was written locally since the last pass', async () => {
    // An unchanged REMOTE says nothing about local edits, so a matching digest alone must never settle the
    // pass. It DOES settle the download half — the digest we offered is proof we already merged that body,
    // so re-pulling it could only reproduce our own database — but the upload half must still run.
    const computeSync = servingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);

    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));
    version.mockReturnValue(8); // a local write advanced the user-data counter
    const deps = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'pushed-only' });
    // The digest is offered regardless of the local counter: it asks a question purely about the REMOTE.
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
    // …and the local write still went up.
    expect(deps.pushDb).toHaveBeenCalled();
  });

  it('should KEEP the memo when the Mac becomes unreachable, so one blip does not cost the session', async () => {
    // An unreachable pass did nothing — no body fetched, no merge, no apply, no local write — so what the
    // memo records is still true, and the memo is only ever a hint the peer adjudicates (a Mac that moved
    // while unreachable answers with a different digest and the full pass runs). Forgetting it here used
    // to cost the WHOLE SESSION: `hydratePersistedDigest` re-seeds from the persisted column at most once
    // per session, so a nulled memo could never be refilled before the next launch, and every later pass
    // re-pulled the entire ~23.9MB snapshot.
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync, now: () => 5_000 }));

    // A blip arms the dormant backoff; the recovery pass is placed past the 2-min window so it actually
    // probes again (an idle re-attempt inside the window is deliberately backed off — see its own test).
    await runPairedCallHome(
      makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')), now: () => 6_000 }),
    );
    const afterRecovery = await runPairedCallHome(makeDeps({ computeSync, now: () => 6_000 + 3 * 60_000 }));

    expect(afterRecovery).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
  });

  it('should NOT remember a payload that ended in a conflict prompt', async () => {
    // Nothing is settled until the user decides, so the same payload must be re-offered next time.
    const conflicted = servingDigest('digest-A', {
      merged: { ...emptySnapshot(), people: [person('p1'), person('p2')] },
      conflicts: [
        { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'close', locked: null, suggested: null },
      ],
    });

    const first = await runPairedCallHome(makeDeps({ computeSync: conflicted }));
    const second = await runPairedCallHome(makeDeps({ computeSync: conflicted }));

    expect(first).toEqual({ status: 'decided', decision: 'prompt-conflicts' });
    expect(second).toEqual({ status: 'decided', decision: 'prompt-conflicts' });
  });

  it('should short-circuit WITHOUT committing, converging or touching the wake lock', async () => {
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync }));

    const deps = makeDeps({ computeSync });
    await runPairedCallHome(deps);

    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.startServer).not.toHaveBeenCalled();
    expect(deps.pushDb).not.toHaveBeenCalled();
    expect(deps.keepAwake).not.toHaveBeenCalled();
  });

  it('should still clear the sync indicator on a short-circuited pass', async () => {
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync }));

    const deps = makeDeps({ computeSync });
    await runPairedCallHome(deps);

    expect(deps.onSyncStart).toHaveBeenCalledTimes(1);
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
  });

  it('should refresh the stored connection stamp even when short-circuiting', async () => {
    // The Mac answered, so "last synced" is honestly now — the pass just had nothing to do.
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync, now: () => 1000 }));

    await runPairedCallHome(makeDeps({ computeSync, now: () => 9999 }));
    const paired = readPairedDesktop();

    expect(paired?.lastSyncedAt).toBe(9999);
  });

  it('should skip the ~23.9MB TRANSFER, not just the merge, once the desktop can answer the digest probe', async () => {
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');

    const first = await runPairedCallHome(makeDeps({ computeSync }));
    const transfersAfterFirst = transfers.count;
    const second = await runPairedCallHome(makeDeps({ computeSync }));

    expect(first).toEqual({ status: 'decided', decision: 'noop' });
    expect(second).toEqual({ status: 'unchanged' });
    // The first pass had to pull the body (there was nothing to compare against); every idle pass after it
    // settles on the probe alone.
    expect(transfersAfterFirst).toBe(1);
    expect(transfers.count).toBe(1);
  });

  it('should keep skipping across many idle passes without ever transferring again', async () => {
    // The phone calls home on EVERY foreground, which is why the repeat case is the one that matters.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');
    await runPairedCallHome(makeDeps({ computeSync }));

    const outcomes = [];
    for (let i = 0; i < 5; i += 1) outcomes.push(await runPairedCallHome(makeDeps({ computeSync })));

    expect(outcomes).toEqual(Array.from({ length: 5 }, () => ({ status: 'unchanged' })));
    expect(transfers.count).toBe(1);
  });

  it('should still PUSH local changes when the remote has not moved — skipping a download never skips an upload', async () => {
    // THE LOAD-BEARING SAFETY PROPERTY, and the shape of the fix. A local write advances the user-data
    // counter. The Mac's digest still matches, which proves it holds nothing we haven't merged — so there
    // is no delta to compute and the ~23.9MB download is pure waste — but we hold something IT lacks, so
    // the upload must still go. Skip the download, still do the upload.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A', {
      merged: { ...emptySnapshot(), people: [person('p1')] },
    });
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    version.mockReturnValue(8); // a local edit landed since the last pass
    const deps = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'pushed-only' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
    // The upload happened…
    expect(deps.pushDb).toHaveBeenCalled();
    // …and the body was never re-downloaded. This is the ~23.9MB (five of twenty-one pulls in a measured
    // 21-hour window) the old gate spent re-learning rows the phone already held.
    expect(transfers.count).toBe(1);
    // Nothing was merged or committed, because nothing was pulled to merge.
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it('should resume skipping ENTIRELY on the pass after the local change was pushed — no ping-pong', async () => {
    // TERMINATION. The push re-baselines the watermark onto the version it demonstrably carried, so the
    // very next pass reads "converged both ways" and skips everything. Without that, an idle Mac whose
    // digest does NOT move after hydrating us (its post-hydrate repair was a no-op) would find a matching
    // digest and a still-moved counter on every later foreground and push the whole database again, forever.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    version.mockReturnValue(8);
    const pushing = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const pushed = await runPairedCallHome(pushing);

    // Three more foregrounds with nothing new: each must settle on the ~90-byte probe alone.
    const later = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const afterSettling = [
      await runPairedCallHome(later),
      await runPairedCallHome(later),
      await runPairedCallHome(later),
    ];

    expect(pushed).toEqual({ status: 'pushed-only' });
    expect(afterSettling).toEqual([{ status: 'unchanged' }, { status: 'unchanged' }, { status: 'unchanged' }]);
    // Exactly ONE push for the one edit — the sequence cannot oscillate.
    expect(pushing.pushDb).toHaveBeenCalledTimes(1);
    expect(later.pushDb).not.toHaveBeenCalled();
    // And only the cold first pass ever moved the body.
    expect(transfers.count).toBe(1);
  });

  it('should keep retrying the upload — and keep skipping the download — while the push keeps FAILING', async () => {
    // The watermark is only re-baselined by a push the desktop ACCEPTED, so a legacy desktop with no
    // `/sync-push` route (or a transient failure) leaves the edit owed and the next pass tries again. The
    // retry is deliberately cheap: the digest still matches, so it costs a ~90-byte probe rather than a
    // fresh ~23.9MB body. Erring toward a wasted upload is correct here; the alternative is claiming
    // delivery we can't prove and stranding the edit.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    version.mockReturnValue(8);
    const failing = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(false) });
    const first = await runPairedCallHome(failing);
    const second = await runPairedCallHome(failing);

    expect(first).toEqual({ status: 'pushed-only' });
    expect(second).toEqual({ status: 'pushed-only' });
    expect(failing.pushDb).toHaveBeenCalledTimes(2);
    expect(transfers.count).toBe(1);
  });

  it('should keep skipping across idle passes even though the pairing bookkeeping write churns the UI store version', async () => {
    // DEFECT B regression guard. `updatePairedDesktopConnection` writes `paired_desktop` + bumps the UI
    // store version on EVERY pass (and on a device the native change listener echoes that same row write).
    // The digest short-circuit must key off the USER-DATA counter — which those bookkeeping writes do NOT
    // move — or every idle pass re-pulls the whole ~23.9MB body (the bug). No `getUserDataVersion` override
    // here: the real (mocked) store is exercised, so the churn is live.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');

    const first = await runPairedCallHome(makeDeps({ computeSync }));
    const idle = [];
    for (let i = 0; i < 5; i += 1) idle.push(await runPairedCallHome(makeDeps({ computeSync })));

    // The UI store version really did move every pass (proving the bookkeeping churn is live)…
    expect(mockStore.version).toBeGreaterThan(1);
    // …yet only the first pass transferred; every idle pass after it settled on the probe alone.
    expect(first).toEqual({ status: 'decided', decision: 'noop' });
    expect(idle).toEqual(Array.from({ length: 5 }, () => ({ status: 'unchanged' })));
    expect(transfers.count).toBe(1);
  });

  it('should skip the FIRST unchanged sync after a relaunch using the digest persisted last session', async () => {
    // DEFECT A regression guard. The in-memory memo dies on relaunch, but the digest persisted on the
    // (non-synced) paired record survives — so a cold start can still offer it to the probe and skip.
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');

    // Session 1: a normal converged pass persists the merged digest.
    await runPairedCallHome(makeDeps({ computeSync }));
    const persisted = readPairedDesktop()?.lastMergedDigest;

    // Simulate a relaunch: the in-memory memo (and the hydration flag) reset, the persisted digest lives on.
    resetUnchangedMemoForTests();
    const afterRelaunch = await runPairedCallHome(makeDeps({ computeSync }));

    expect(persisted).toBe('digest-A');
    // The probe GET is issued on the very first post-relaunch pass, using the persisted digest…
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
    // …and it settles the pass without a second full transfer.
    expect(afterRelaunch).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('should PUSH, not silently settle, after a relaunch when a local edit landed before the first sync', async () => {
    // COLD START. The persisted digest still answers the remote question — the Mac would serve a body this
    // device merged last session — so it is offered and the download is skipped. What it does NOT answer is
    // whether the edit made since launch has been delivered, so the pass must push. Never a false settle
    // that strands the upload. (This is the cold-start repair treadmill: a handful of rows written by
    // `initDatabaseSync` used to cost a full ~23.9MB pull on the first foreground of every launch.)
    const { computeSync, transfers } = servingDigestWithProbe('digest-A');
    await runPairedCallHome(makeDeps({ computeSync })); // session 1 persists digest-A

    resetUnchangedMemoForTests(); // relaunch
    mockStore.userDataVersion = 1; // a local edit landed before the first sync this session
    const deps = makeDeps({ computeSync, pushDb: jest.fn().mockResolvedValue(true) });
    const afterRelaunch = await runPairedCallHome(deps);

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
    expect(afterRelaunch).toEqual({ status: 'pushed-only' });
    expect(deps.pushDb).toHaveBeenCalled();
    expect(transfers.count).toBe(1);
  });
});

describe('runPairedCallHome — reachability gate + dormant backoff', () => {
  beforeEach(() => {
    resetUnchangedMemoForTests();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  });

  it('should NOT fetch the snapshot, report unreachable, and PRESERVE the memo when the desktop is absent', async () => {
    // A reachable pass first establishes the unchanged-payload memo.
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync, now: () => 1_000 }));
    const memoBefore = readUnchangedMemoForTests();

    // Now the probe finds no desktop: the full sync must never run, and the memo must survive untouched
    // (clearing it re-pulls the whole ~23.9MB body on every later pass — the regression this guards).
    const absentCompute = jest.fn();
    const deps = makeDeps({ computeSync: absentCompute, probe: jest.fn().mockResolvedValue(null), now: () => 2_000 });
    const outcome = await runPairedCallHome(deps);
    const memoAfter = readUnchangedMemoForTests();

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(absentCompute).not.toHaveBeenCalled();
    expect(deps.onUnreachable).toHaveBeenCalledTimes(1);
    expect(memoAfter).toEqual(memoBefore);
  });

  it('should NOT raise the "Syncing…" chip at all for an absent desktop (begin/end balanced, nothing stuck)', async () => {
    const deps = makeDeps({ computeSync: jest.fn(), probe: jest.fn().mockResolvedValue(null) });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(deps.onSyncStart).not.toHaveBeenCalled();
    expect(deps.onSyncEnd).not.toHaveBeenCalled();
  });

  it('should release the re-entry guard after an absent pass so a later pass can run', async () => {
    const absent = makeDeps({ computeSync: jest.fn(), probe: jest.fn().mockResolvedValue(null), now: () => 1_000 });
    await runPairedCallHome(absent);

    // Well past the backoff window, a reachable pass must proceed normally — proof the guard wasn't left held.
    const computeSync = servingDigest('digest-A');
    const outcome = await runPairedCallHome(makeDeps({ computeSync, now: () => 1_000 + 5 * 60_000 }));

    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
    expect(computeSync).toHaveBeenCalledTimes(1);
  });

  it('should short-circuit WITHOUT probing inside the backoff window when nothing is pending', async () => {
    const computeSync = servingDigest('digest-A');
    await runPairedCallHome(makeDeps({ computeSync, now: () => 1_000 })); // reachable → memo digest-A@v0

    // First absent pass arms the backoff.
    await runPairedCallHome(
      makeDeps({ computeSync: jest.fn(), probe: jest.fn().mockResolvedValue(null), now: () => 2_000 }),
    );

    // A second foreground moments later, still nothing pending: the probe is not even issued.
    const probe = jest.fn().mockResolvedValue(null);
    const deps = makeDeps({ computeSync: jest.fn(), probe, now: () => 3_000 });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(probe).not.toHaveBeenCalled();
    expect(deps.onSyncStart).not.toHaveBeenCalled();
    expect(deps.onUnreachable).not.toHaveBeenCalled();
  });

  it('should STILL probe inside the backoff window when there are pending local edits', async () => {
    const computeSync = servingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(0);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version, now: () => 1_000 }));

    await runPairedCallHome(
      makeDeps({
        computeSync: jest.fn(),
        probe: jest.fn().mockResolvedValue(null),
        getUserDataVersion: version,
        now: () => 2_000,
      }),
    ); // absent → backoff armed

    version.mockReturnValue(1); // a local edit landed since the last successful merge
    const probe = jest.fn().mockResolvedValue(null);
    const deps = makeDeps({ computeSync: jest.fn(), probe, getUserDataVersion: version, now: () => 3_000 });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('should raise the chip only AFTER a positive probe and hand the RESOLVED coords to computeSync', async () => {
    const computeSync = servingDigest('digest-A');
    const probe = jest.fn().mockResolvedValue({ resolved: { host: '10.0.0.5', port: 7000, token: 'tok' } });
    const deps = makeDeps({ computeSync, probe });

    await runPairedCallHome(deps);
    const probeOrder = probe.mock.invocationCallOrder[0];
    const startOrder = deps.onSyncStart.mock.invocationCallOrder[0];

    expect(probeOrder).toBeLessThan(startOrder);
    // computeSync is addressed at the probe's resolved coords (an mDNS-refreshed host after an IP change),
    // so it never re-runs discovery.
    expect(computeSync).toHaveBeenCalledWith(
      { host: '10.0.0.5', port: 7000, token: 'tok', hosts: [] },
      { knownDigest: undefined, yield: expect.any(Function) },
    );
    expect(deps.onSyncStart).toHaveBeenCalledTimes(1);
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
  });

  it('should clear the backoff on a reachable pass so a later failure notifies + backs off fresh', async () => {
    const computeSync = servingDigest('digest-A');
    // Absent → backoff armed.
    await runPairedCallHome(
      makeDeps({ computeSync: jest.fn(), probe: jest.fn().mockResolvedValue(null), now: () => 1_000 }),
    );
    // Reachable → backoff cleared.
    await runPairedCallHome(makeDeps({ computeSync, now: () => 2_000 }));

    // A fresh absent pass moments after the good one must still PROBE (the window was cleared, not carried
    // over) and report unreachable honestly.
    const probe = jest.fn().mockResolvedValue(null);
    const deps = makeDeps({ computeSync: jest.fn(), probe, now: () => 3_000 });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(deps.onUnreachable).toHaveBeenCalledTimes(1);
  });
});

describe('runPairedCallHome', () => {
  beforeEach(() => {
    resetUnchangedMemoForTests();
  });

  it('should do nothing (and not connect) when the phone is not paired', async () => {
    const deps = makeDeps();

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'not-paired' });
    expect(deps.computeSync).not.toHaveBeenCalled();
    expect(deps.navigateToReview).not.toHaveBeenCalled();
  });

  it('should connect using the stored host/port/token when paired', async () => {
    writePairedDesktop({ host: '192.168.1.42', port: 6060, token: 'lan-token', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: emptySnapshot(), conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local: emptySnapshot(),
        resolved: { host: '192.168.1.42', port: 6060, token: 'lan-token' },
      }),
    });

    await runPairedCallHome(deps);

    expect(deps.computeSync).toHaveBeenCalledWith(
      {
        host: '192.168.1.42',
        port: 6060,
        token: 'lan-token',
        hosts: [],
      },
      // Second argument carries the unchanged-payload short-circuit hint (cold, so nothing to offer) plus
      // the yield seam the background pass injects so the heavy compute phases don't block as one block.
      { knownDigest: undefined, yield: expect.any(Function) },
    );
  });

  it('should report unreachable (and NOT refresh last_synced_at) when the connect fails', async () => {
    writePairedDesktop({ host: 'stale', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')) });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).not.toHaveBeenCalled();
    // last_synced_at stays at the pair time (1), never advanced by a failed connect.
    expect(readPairedDesktop()?.lastSyncedAt).toBe(1);
  });

  it('should surface an HONEST unreachable notice (not a silent success) when the connect fails', async () => {
    writePairedDesktop({ host: 'stale', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')) });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(deps.onUnreachable).toHaveBeenCalledTimes(1);
  });

  it('default notifier: surfaces one neutral info pill on unreachable, then throttles a quick repeat', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { showInfoPill } = require('@/hooks/use-success-toast') as { showInfoPill: jest.Mock };
    showInfoPill.mockClear();
    writePairedDesktop({ host: 'stale', port: 1, token: 'tok', pairedAt: 1 });
    const offline = () => makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')), onUnreachable: undefined });

    // Two unreachable passes moments apart (real epoch clocks) — the second is inside the cooldown.
    await runPairedCallHome({ ...offline(), now: () => 1_700_000_000_000 });
    await runPairedCallHome({ ...offline(), now: () => 1_700_000_001_000 });

    expect(showInfoPill).toHaveBeenCalledTimes(1);
  });

  it('default notifier: a successful sync resets the cooldown so a LATER failure notifies again', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { showInfoPill } = require('@/hooks/use-success-toast') as { showInfoPill: jest.Mock };
    showInfoPill.mockClear();
    writePairedDesktop({ host: 'stale', port: 1, token: 'tok', pairedAt: 1 });
    const offline = () => makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')), onUnreachable: undefined });
    const ok = () =>
      makeDeps({
        onUnreachable: undefined,
        computeSync: jest.fn().mockResolvedValue({
          result: { merged: emptySnapshot(), conflicts: [], stats: emptyStats },
          remote: emptySnapshot(),
          local: emptySnapshot(),
          resolved: { host: 'h', port: 1, token: 'tok' },
        }),
      });

    // A time base far from the other default-path test so the shared module cooldown can't cross-talk.
    await runPairedCallHome({ ...offline(), now: () => 1_800_000_000_000 }); // pill #1
    await runPairedCallHome({ ...ok(), now: () => 1_800_000_000_500 }); // success clears the cooldown
    await runPairedCallHome({ ...offline(), now: () => 1_800_000_001_000 }); // pill #2 (not throttled)

    expect(showInfoPill).toHaveBeenCalledTimes(2);
  });

  it('should NOT surface an unreachable notice on a successful connect', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: emptySnapshot(), conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local: emptySnapshot(),
        resolved: { host: 'h', port: 1, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);

    expect(deps.onUnreachable).not.toHaveBeenCalled();
  });

  it('should refresh the stored host/port + last_synced_at on a successful connect', async () => {
    writePairedDesktop({ host: 'old', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: emptySnapshot(), conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local: emptySnapshot(),
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);

    const record = readPairedDesktop();
    expect(record?.lastKnownHost).toBe('10.0.0.5');
    expect(record?.lastKnownPort).toBe(7000);
    expect(record?.lastSyncedAt).toBe(5000);
  });

  it('should stay silent (noop) when the dry-run delta is empty', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: { ...emptySnapshot(), people: [person('p1')] }, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: 'h', port: 1, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).not.toHaveBeenCalled();
  });

  it('should silently commit + close the loop when paired with a non-empty, conflict-free delta', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.commit).toHaveBeenCalledWith(merged);
    // Closed the loop against the RESOLVED desktop coords, carrying the STORED token.
    expect(deps.startServer).toHaveBeenCalledTimes(1);
    expect(deps.requestConverge).toHaveBeenCalledWith(
      { host: '10.0.0.5', port: 7000, token: 'tok' },
      { host: '10.0.0.9', port: 6000, token: 'ptok' },
    );
    // Silent — never navigates the user anywhere.
    expect(deps.navigateToReview).not.toHaveBeenCalled();
  });

  it('should COMMIT the pulled desktop union even when the converge return hop is NOT acked (decoupled from converge)', async () => {
    // Problem A/B decoupling: the phone pulled + merged the desktop snapshot; the converge-BACK (desktop
    // re-pulling this phone) can stall/timeout, but that must NEVER discard the desktop changes the phone
    // already applied. A non-acked converge still leaves the local commit intact.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      requestConverge: jest.fn().mockResolvedValue(false), // desktop never acked the converge
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.commit).toHaveBeenCalledWith(merged); // applied locally regardless of the converge outcome
  });

  it('should COMMIT the pulled desktop union even when the converge return hop THROWS (converge failure is non-fatal)', async () => {
    // Same guarantee under a HARD converge failure (the stalled/timed-out full-DB pull rejecting): the
    // local apply happens BEFORE closeLoop, and closeLoop swallows, so the commit is never undone.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      requestConverge: jest.fn().mockRejectedValue(new Error('ETIMEDOUT mid-transfer')),
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.commit).toHaveBeenCalledWith(merged); // desktop changes kept even though converge threw
  });

  it('should route circle conflicts to the review surface WITHOUT committing', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'close', locked: null, suggested: null },
    ];
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts, stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'prompt-conflicts' });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).toHaveBeenCalledWith({ host: '10.0.0.5', port: 7000, token: 'tok' });
  });

  it('should AUTO-APPLY a desktop-only circle move (one side pinned) instead of prompting', async () => {
    // Symptom #2: the user moved a friend to a new circle on the DESKTOP only. The merge surfaces a
    // one-sided conflict (suggested = the mover's side) and resolves the merged circle to it, so there
    // IS a delta. This must silently auto-apply + converge — never strand the move behind a prompt.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = {
      ...emptySnapshot(),
      people: [{ ...person('p1'), circle: 'friends', circleLocked: 1 } as unknown as DbSnapshot['people'][number]],
    };
    const oneSidedConflict = {
      key: 'k1',
      name: 'Alex',
      localCircle: 'inner',
      remoteCircle: 'friends',
      locked: 'remote',
      suggested: 'remote',
    };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [oneSidedConflict], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.commit).toHaveBeenCalledWith(merged);
    expect(deps.requestConverge).toHaveBeenCalledTimes(1);
    expect(deps.navigateToReview).not.toHaveBeenCalled();
  });

  it('should STILL prompt a true (both-pinned) conflict even when the merge resolves to local (empty delta)', async () => {
    // Both devices pinned the same friend to different circles; the deterministic merge lands on the
    // local circle, so the delta is empty. It must NOT be dropped as a silent noop — the blocking
    // conflict is decided before the empty-delta short-circuit.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const bothPinnedConflict = {
      key: 'k1',
      name: 'Alex',
      localCircle: 'inner',
      remoteCircle: 'friends',
      locked: 'both',
      suggested: null,
    };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        // merged === local ⇒ empty delta.
        result: { merged: { ...emptySnapshot(), people: [person('p1')] }, conflicts: [bothPinnedConflict], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'prompt-conflicts' });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).toHaveBeenCalledWith({ host: '10.0.0.5', port: 7000, token: 'tok' });
  });

  it('should route Assistant enrichment to the review surface WITHOUT committing', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const rel = { id: 'rel_new', personId: 'p1', name: 'Jamie', normalizedName: 'jamie', relationship: 'wife' };
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = {
      ...emptySnapshot(),
      people: [person('p1')],
      relationships: [rel as unknown as NonNullable<DbSnapshot['relationships']>[number]],
    };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'prompt-enrichment' });
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).toHaveBeenCalledTimes(1);
  });

  it('should raise and then clear the "Syncing…" indicator around an auto-apply run', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);

    expect(deps.onSyncStart).toHaveBeenCalledTimes(1);
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
  });

  it('should run SILENTLY (no "Syncing…" pill) by default — a routine background pass raises nothing', async () => {
    // The production background hook leaves `showSyncPill` unset, so even a full reachable auto-apply
    // pass must never raise the pill: the phone calls home on every foreground and a pill on each is
    // pure noise. Only an explicit QR-pairing caller opts in (makeDeps defaults it true above).
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      showSyncPill: false,
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.onSyncStart).not.toHaveBeenCalled();
    expect(deps.onSyncEnd).not.toHaveBeenCalled();
  });

  it('should still clear the indicator on a `noop` decision (nothing to apply, nothing to converge)', async () => {
    // The no-op branch neither commits nor closes the loop, so it is the one settled outcome with no
    // teardown of its own — the chip clears purely because the single `finally` owns it. Asserted
    // directly so a future per-branch cleanup can't quietly leave this path spinning.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const identical = { ...emptySnapshot(), people: [person('p1')] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: identical, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local: identical,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
    expect(deps.keepAwake).not.toHaveBeenCalled();
  });

  it('should still clear the indicator when the desktop is unreachable', async () => {
    writePairedDesktop({ host: 'stale', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({ computeSync: jest.fn().mockRejectedValue(new Error('offline')) });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unreachable' });
    expect(deps.onSyncStart).toHaveBeenCalledTimes(1);
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
  });

  it('should NOT touch the indicator when the phone is not paired (no work to do)', async () => {
    const deps = makeDeps();

    await runPairedCallHome(deps);

    expect(deps.onSyncStart).not.toHaveBeenCalled();
    expect(deps.onSyncEnd).not.toHaveBeenCalled();
  });

  it('should yield the JS thread BEFORE the heavy commit so a queued tap is serviced first', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);
    const yields = deps.yield.mock.invocationCallOrder;
    const commitOrder = deps.commit.mock.invocationCallOrder[0];

    // The commit (the heavy synchronous SQLite apply) is preceded by a thread yield, so a tap queued
    // during the (also synchronous) merge is serviced before the apply begins.
    expect(yields.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...yields.filter((order) => order < commitOrder))).toBeLessThan(commitOrder);
  });

  it('should ALSO yield the JS thread AFTER the commit, so the apply and the push are not one block', async () => {
    // The apply and the push's serialization (VACUUM + a ~20MB file read) used to run back-to-back with
    // nothing in between — a single multi-second stretch on a foreground return, which is what the app
    // felt like when reopened. The bytes are unchanged; only the scheduling is.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      pushDb: jest.fn().mockResolvedValue(true),
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);
    const commitOrder = deps.commit.mock.invocationCallOrder[0];
    const pushOrder = deps.pushDb.mock.invocationCallOrder[0];
    const between = deps.yield.mock.invocationCallOrder.filter(
      (order) => order > commitOrder && order < pushOrder,
    );

    expect(between.length).toBeGreaterThanOrEqual(1);
  });

  it('should hand the push the yield seam so its own VACUUM/read phases can release the thread too', async () => {
    // Breaking up the block only works if it reaches INSIDE the serialization: the yield between commit
    // and push does nothing for the VACUUM → read → upload phases, which is where most of the time goes.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const deps = makeDeps({
      pushDb: jest.fn().mockResolvedValue(true),
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    });

    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledWith(
      { host: '10.0.0.5', port: 7000, token: 'tok' },
      { yield: deps.yield },
    );
  });
});

describe('runPairedCallHome — converge return-leg keep-alive (anti-suspend)', () => {
  const withDelta = () => {
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    return {
      local,
      merged,
      computeSync: jest.fn().mockResolvedValue({
        result: { merged, conflicts: [], stats: emptyStats },
        remote: emptySnapshot(),
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
    };
  };

  it('should hold a wake lock and cue the user to keep the app open once the desktop acks the pull', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({ computeSync: withDelta().computeSync });

    await runPairedCallHome(deps);

    // The whole converge window is held awake so an idle auto-lock can't suspend the app before the
    // desktop reaches back in, and the user is cued not to switch away.
    expect(deps.keepAwake).toHaveBeenCalledTimes(1);
    expect(deps.onConvergeServing).toHaveBeenCalledTimes(1);
    // Still serving — the wake lock is released only when the scheduled teardown runs.
    expect(deps.releaseWake).not.toHaveBeenCalled();
  });

  it('should acquire the wake lock BEFORE asking the desktop to pull', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({ computeSync: withDelta().computeSync });

    await runPairedCallHome(deps);
    const keepOrder = deps.keepAwake.mock.invocationCallOrder[0];
    const convergeOrder = deps.requestConverge.mock.invocationCallOrder[0];

    expect(keepOrder).toBeLessThan(convergeOrder);
  });

  it('should release the wake lock when the scheduled teardown fires', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    let scheduledStop: (() => void) | null = null;
    const deps = makeDeps({
      computeSync: withDelta().computeSync,
      scheduleServerStop: jest.fn((fn: () => void) => {
        scheduledStop = fn;
      }),
    });

    await runPairedCallHome(deps);

    expect(deps.releaseWake).not.toHaveBeenCalled(); // grace window still open
    scheduledStop!();
    expect(deps.releaseWake).toHaveBeenCalledTimes(1); // teardown releases it
  });

  it('should release the wake lock and NOT cue the user when the desktop never acks', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta().computeSync,
      requestConverge: jest.fn().mockResolvedValue(false),
    });

    await runPairedCallHome(deps);

    expect(deps.keepAwake).toHaveBeenCalledTimes(1);
    expect(deps.releaseWake).toHaveBeenCalledTimes(1); // stopped immediately — nothing is coming
    expect(deps.onConvergeServing).not.toHaveBeenCalled(); // no false "keep open" cue when no pull will run
  });

  it('should release the wake lock (and not cue) when the converge request throws', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta().computeSync,
      requestConverge: jest.fn().mockRejectedValue(new Error('ETIMEDOUT mid-transfer')),
    });

    await runPairedCallHome(deps);

    expect(deps.releaseWake).toHaveBeenCalledTimes(1);
    expect(deps.onConvergeServing).not.toHaveBeenCalled();
  });
});

describe('runPairedCallHome — converge return-leg PUSH (durable outbound)', () => {
  const withDelta = () => {
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    return jest.fn().mockResolvedValue({
      result: { merged, conflicts: [], stats: emptyStats },
      remote: emptySnapshot(),
      local,
      resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
    });
  };

  it('should PUSH the union to the desktop and, on success, SKIP the fragile pull entirely', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      pushDb: jest.fn().mockResolvedValue(true), // desktop hydrated the pushed bytes
    });

    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledTimes(1);
    expect(deps.pushDb).toHaveBeenCalledWith(
      { host: '10.0.0.5', port: 7000, token: 'tok' },
      // The yield seam rides along so the push's own heavy phases can release the thread (see its own
      // test below); the coords are what this case is pinning.
      { yield: expect.any(Function) },
    );
    // A successful push means the desktop is already converged — the inbound pull server is never stood up.
    expect(deps.startServer).not.toHaveBeenCalled();
    expect(deps.requestConverge).not.toHaveBeenCalled();
  });

  it('should hold the wake lock around the push and release it (balanced) with no scheduled teardown', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      pushDb: jest.fn().mockResolvedValue(true),
    });

    await runPairedCallHome(deps);

    expect(deps.keepAwake).toHaveBeenCalledTimes(1);
    // Push finishes synchronously inside the call-home, so the lock is released now — not deferred to a
    // grace-window teardown — and no "keep open" cue is needed (nothing inbound will follow).
    expect(deps.releaseWake).toHaveBeenCalledTimes(1);
    expect(deps.scheduleServerStop).not.toHaveBeenCalled();
    expect(deps.onConvergeServing).not.toHaveBeenCalled();
  });

  it('should acquire the wake lock BEFORE attempting the push', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      pushDb: jest.fn().mockResolvedValue(true),
    });

    await runPairedCallHome(deps);
    const keepOrder = deps.keepAwake.mock.invocationCallOrder[0];
    const pushOrder = deps.pushDb.mock.invocationCallOrder[0];

    expect(keepOrder).toBeLessThan(pushOrder);
  });

  it('should FALL BACK to the pull path when the push fails or the desktop is too old', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      pushDb: jest.fn().mockResolvedValue(false), // push unsupported/failed → clean fallback
    });

    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledTimes(1);
    // Fallback: the legacy pull path stands up the server, asks the desktop to pull, and cues the user.
    expect(deps.startServer).toHaveBeenCalledTimes(1);
    expect(deps.requestConverge).toHaveBeenCalledTimes(1);
    expect(deps.onConvergeServing).toHaveBeenCalledTimes(1);
  });

  it('should try the push BEFORE standing up the pull server (push-first ordering)', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      pushDb: jest.fn().mockResolvedValue(false),
    });

    await runPairedCallHome(deps);
    const pushOrder = deps.pushDb.mock.invocationCallOrder[0];
    const serverOrder = deps.startServer.mock.invocationCallOrder[0];

    expect(pushOrder).toBeLessThan(serverOrder);
  });

  it('should still fall back (and release the wake lock) when the push THROWS unexpectedly', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const deps = makeDeps({
      computeSync: withDelta(),
      // pushDb is contracted not to throw, but a surprise must not skip the fallback or pin the screen.
      pushDb: jest.fn().mockRejectedValue(new Error('unexpected')),
      requestConverge: jest.fn().mockResolvedValue(false), // non-ack → immediate teardown → wake released
    });

    await runPairedCallHome(deps);

    expect(deps.startServer).toHaveBeenCalledTimes(1); // fell back despite the throw
    expect(deps.releaseWake).toHaveBeenCalledTimes(1);
  });
});

describe('runPairedCallHome — return-leg push GATE (don’t upload what the desktop already has)', () => {
  // An `auto-apply` only says the union differs from OUR database — which is equally true when the change
  // came entirely FROM the desktop. Every such pass used to upload the whole ~20MB database back, carrying
  // nothing the desktop lacked (the production log that started this: 20,594,688 bytes pushed to
  // communicate a delta of one touchpoint). These cases pin what the gate does and — more importantly —
  // what it must NEVER skip.
  //
  // The pooled `shared_circle_contributions` / `shared_circle_evictions` are the reason the gate can't be
  // the snapshot comparison alone: they ride NO snapshot, so this push is the only way they reach the
  // desktop. The relay FINGERPRINT is the second half of the gate, and these tests drive it directly.

  const p1 = person('p1');
  const p2 = person('p2');
  const p3 = person('p3');

  /** The desktop moved and we adopted it: the union equals the body the desktop served us. */
  const desktopOnly = () => ({
    local: { ...emptySnapshot(), people: [p1] },
    remote: { ...emptySnapshot(), people: [p1, p2] },
    merged: { ...emptySnapshot(), people: [p1, p2] },
  });

  /** Both sides moved: the union is new to the desktop too, so it must be uploaded. */
  const bothSides = () => ({
    local: { ...emptySnapshot(), people: [p1, p2] },
    remote: { ...emptySnapshot(), people: [p1, p3] },
    merged: { ...emptySnapshot(), people: [p1, p2, p3] },
  });

  const syncing = (shape: { local: DbSnapshot; remote: DbSnapshot; merged: DbSnapshot }) =>
    jest.fn().mockResolvedValue({
      result: { merged: shape.merged, conflicts: [], stats: emptyStats },
      remote: shape.remote,
      local: shape.local,
      resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
    });

  /**
   * Run one pass whose push the desktop ACCEPTS, so the relay-fingerprint watermark is armed. Every
   * "should skip" case needs this first: the watermark is cold on a fresh session precisely so the first
   * push of a session always goes out.
   */
  const armWatermark = async (fingerprint: () => string) => {
    await runPairedCallHome(
      makeDeps({
        computeSync: syncing(desktopOnly()),
        pushDb: jest.fn().mockResolvedValue(true),
        readRelayFingerprint: fingerprint,
      }),
    );
  };

  beforeEach(() => {
    resetUnchangedMemoForTests();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  });

  it('should PUSH on the first pass of a session, before anything proves the desktop has our relay rows', async () => {
    // The watermark dies with the session, deliberately: a redundant push is wasteful, a skipped one
    // loses data, so "don't know" must resolve to "push".
    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.pushDb).toHaveBeenCalledTimes(1);
  });

  it('should SKIP the push on a desktop-only pass once the desktop provably holds our relay rows', async () => {
    // THE WIN. The desktop's own body already IS the union and it has our relay rows, so this pass
    // converges both devices with a download alone.
    await armWatermark(() => 'relay-A');

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.pushDb).not.toHaveBeenCalled();
  });

  it('should still COMMIT the desktop’s changes on a pass whose push is skipped', async () => {
    // Skipping the upload must never skip the download's apply — the whole point of the pass is that the
    // desktop's changes land here.
    await armWatermark(() => 'relay-A');
    const shape = desktopOnly();

    const deps = makeDeps({
      computeSync: syncing(shape),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(deps);

    expect(deps.commit).toHaveBeenCalledWith(shape.merged);
  });

  it('should NOT stand up the pull server, ask for a converge, or hold the screen awake when it skips', async () => {
    // A skipped return leg means the WHOLE leg is skipped: no ephemeral LAN server, no wake lock, no
    // "keep Dunbar open" cue for work that isn't happening.
    await armWatermark(() => 'relay-A');

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(deps);

    expect(deps.startServer).not.toHaveBeenCalled();
    expect(deps.requestConverge).not.toHaveBeenCalled();
    expect(deps.keepAwake).not.toHaveBeenCalled();
    expect(deps.onConvergeServing).not.toHaveBeenCalled();
  });

  it('should still clear the "Syncing…" indicator on a pass whose push is skipped', async () => {
    await armWatermark(() => 'relay-A');

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(deps);

    expect(deps.onSyncStart).toHaveBeenCalledTimes(1);
    expect(deps.onSyncEnd).toHaveBeenCalledTimes(1);
  });

  it('should PUSH when BOTH sides changed, even with the relay watermark armed', async () => {
    // The union carries our rows too, so the desktop is genuinely behind on the snapshot.
    await armWatermark(() => 'relay-A');

    const deps = makeDeps({
      computeSync: syncing(bothSides()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(deps.pushDb).toHaveBeenCalledTimes(1);
  });

  it('should PUSH when OUR RELAY ROWS moved, even though the desktop needs nothing from the snapshot', async () => {
    // THE CONTRIBUTIONS SAFETY PROPERTY. A new pooled contribution (or an eviction) rides no snapshot, so
    // a snapshot-only gate would have silently stopped delivering shared-circle changes to the desktop
    // forever. The fingerprint is what catches it.
    await armWatermark(() => 'relay-A');

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-B', // a contribution/eviction landed since the last push
    });
    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledTimes(1);
  });

  it('should keep skipping while the relay rows stay put, then push again the moment they move', async () => {
    // The two halves together, in the order a real session sees them — so neither a gate that never
    // skips nor one that never resumes pushing can satisfy this.
    let fingerprint = 'relay-A';
    await armWatermark(() => fingerprint);

    const idle = makeDeps({
      computeSync: syncing(desktopOnly()),
      readRelayFingerprint: () => fingerprint,
    });
    await runPairedCallHome(idle);

    fingerprint = 'relay-B';
    const afterRelayChange = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => fingerprint,
    });
    await runPairedCallHome(afterRelayChange);

    expect(idle.pushDb).not.toHaveBeenCalled();
    expect(afterRelayChange.pushDb).toHaveBeenCalledTimes(1);
  });

  it('should NOT arm the watermark on a push the desktop never accepted, so the next pass retries', async () => {
    // A declined/failed push means the desktop does NOT have our relay rows. Recording the fingerprint
    // anyway would strand them for the rest of the session.
    await runPairedCallHome(
      makeDeps({
        computeSync: syncing(desktopOnly()),
        pushDb: jest.fn().mockResolvedValue(false), // old desktop / failed push → fell back to the pull
        readRelayFingerprint: () => 'relay-A',
      }),
    );

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledTimes(1);
  });

  it('should push when the relay fingerprint is UNREADABLE, rather than assume the desktop is current', async () => {
    // `readRelayRowFingerprint` returns '' when there is no DB handle or the read throws. That is
    // "unknown", and unknown must never resolve to "skip".
    await armWatermark(() => '');

    const deps = makeDeps({
      computeSync: syncing(desktopOnly()),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => '',
    });
    await runPairedCallHome(deps);

    // A device with no shared circles still reports zero COUNTS, so '' only ever means the read failed.
    // The watermark is therefore never armed from one, and the push goes out.
    expect(deps.pushDb).toHaveBeenCalledTimes(1);
  });

  it('documents the REMAINING gap: a phone-only change that had to PULL decides `noop` and never reaches the push gate', async () => {
    // NOT introduced by the gate, and NOT changed by it: `decideSyncAction` returns `noop` whenever the
    // union changes nothing LOCALLY, which is exactly the shape of a phone-only edit (merged === local), so
    // the pass ends before the return leg.
    //
    // SCOPE, since the skip-the-download path narrowed this a lot: it now only bites on a pass that actually
    // pulled — i.e. one where the Mac's digest did NOT match the memo (a cold memo, as here, or a Mac that
    // genuinely moved). When the digest DOES match, the pass never reaches `decideSyncAction` at all; it
    // takes the "skip the download, still do the upload" branch and the edit goes up. What is left is the
    // case where the Mac moved too, and there the phone's edit waits for a pass whose union differs from
    // local. On a fully static Mac the driver is its own self-update poll (~20 min), NOT its post-hydrate
    // repair — that only exists after a push has already happened. Pinned so the behaviour is visible
    // rather than inferred, and so it is not mistaken for gate fallout.
    const local = { ...emptySnapshot(), people: [p1, p2] };
    const deps = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        result: { merged: { ...emptySnapshot(), people: [p1, p2] }, conflicts: [], stats: emptyStats },
        remote: { ...emptySnapshot(), people: [p1] },
        local,
        resolved: { host: '10.0.0.5', port: 7000, token: 'tok' },
      }),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });

    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
    expect(deps.pushDb).not.toHaveBeenCalled();
  });
});

/**
 * A desktop whose digest can MOVE between passes, which is what makes the skip safe to reason about: the
 * phone's memo is never trusted on its own — the peer names its live digest in the current pass and that
 * is what decides. `hydrate` models the Mac's post-hydrate repair pass, which rewrites its own database
 * after accepting a push and so changes the body it would serve next.
 */
function peerWithMovingDigest(initialDigest: string) {
  const transfers = { count: 0 };
  const state = { digest: initialDigest };
  const computeSync = jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    if (opts?.knownDigest === state.digest) {
      return {
        unchanged: true as const,
        digest: state.digest,
        resolved: { host: 'h', port: 1, token: 'tok' },
        skippedTransfer: true,
      };
    }
    transfers.count += 1;
    return {
      unchanged: false as const,
      digest: state.digest,
      resolved: { host: 'h', port: 1, token: 'tok' },
      result: { merged: emptySnapshot(), conflicts: [], stats: emptyStats },
      remote: emptySnapshot(),
      local: emptySnapshot(),
    };
  });
  return { computeSync, transfers, serve: (digest: string) => (state.digest = digest) };
}

describe('runPairedCallHome — skip the DOWNLOAD, never the UPLOAD (pull short-circuit)', () => {
  beforeEach(() => {
    resetUnchangedMemoForTests();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  });

  it('should ALWAYS pull when the remote digest CHANGED, even with a local edit pending', async () => {
    // The property that keeps this from becoming "trust the memo". The skip is adjudicated by the PEER in
    // the current pass, not by local state: it names its live digest, and any difference means we pull. So
    // a desktop change can never be skipped, which is the failure mode that would silently diverge.
    const { computeSync, transfers, serve } = peerWithMovingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    version.mockReturnValue(8); // a local edit AND…
    serve('digest-B'); // …the Mac moved too
    const deps = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const outcome = await runPairedCallHome(deps);

    // The memo was offered and MISSED, so the whole pass ran: body pulled, union merged, decision taken.
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'digest-A', yield: expect.any(Function) });
    expect(outcome).toEqual({ status: 'decided', decision: 'noop' });
    expect(transfers.count).toBe(2);
  });

  it('should re-pull as soon as the Mac moves AFTER a pass that skipped the download', async () => {
    // A skip must never be able to wedge the phone into never re-pulling. Nothing about skipping persists:
    // the next pass asks again, and the moment the Mac's answer differs the body comes down.
    const { computeSync, transfers, serve } = peerWithMovingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    version.mockReturnValue(8);
    const skipping = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    expect(await runPairedCallHome(skipping)).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);

    serve('digest-B'); // the Mac's own work moved its body
    const pulling = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    expect(await runPairedCallHome(pulling)).toEqual({ status: 'decided', decision: 'noop' });
    expect(transfers.count).toBe(2);
  });

  it('should NOT ping-pong when the Mac’s post-hydrate repair moves its own digest', async () => {
    // THE OSCILLATION QUESTION. Accepting a push makes the Mac run a repair pass that rewrites its database,
    // so the body it would serve next is DIFFERENT from the one the phone had memoized. The sequence has to
    // terminate: push → Mac repairs → phone pulls the repaired body once → converged and quiet.
    const { computeSync, transfers, serve } = peerWithMovingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    // A local edit. The pass skips the download and pushes; the Mac then hydrates and repairs.
    version.mockReturnValue(8);
    const pushing = makeDeps({
      computeSync,
      getUserDataVersion: version,
      pushDb: jest.fn(async () => {
        serve('digest-A-repaired');
        return true;
      }),
    });
    const pushed = await runPairedCallHome(pushing);

    // Pass 3 sees the repaired digest, pulls it ONCE, and settles.
    const repairPass = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const afterRepair = await runPairedCallHome(repairPass);

    // Pass 4 onward: nothing moved on either side, so every later foreground is a ~90-byte probe.
    const idle = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const quiet = [await runPairedCallHome(idle), await runPairedCallHome(idle)];

    expect(pushed).toEqual({ status: 'pushed-only' });
    expect(afterRepair).toEqual({ status: 'decided', decision: 'noop' });
    expect(quiet).toEqual([{ status: 'unchanged' }, { status: 'unchanged' }]);
    // ONE push for the one edit, and no further upload provoked by the repair.
    expect(pushing.pushDb).toHaveBeenCalledTimes(1);
    expect(repairPass.pushDb).not.toHaveBeenCalled();
    expect(idle.pushDb).not.toHaveBeenCalled();
    // Two bodies total: the cold seeding pull and the one repaired body. Never the skipped one.
    expect(transfers.count).toBe(2);
  });

  it('should treat a Mac that changed and changed BACK as nothing to learn', async () => {
    // The digest describes the BODY, not the history. If the Mac's current body is byte-identical to one we
    // merged, there is nothing in it we don't have, however many states it passed through in between. This
    // is the SAME reliance the existing skip-the-whole-pass short-circuit already places on the digest
    // (`snapshotDigest`: two 32-bit accumulators plus the body length), so the change adds no new exposure
    // to a collision — it reuses the same comparison to answer the same question.
    const { computeSync, transfers, serve } = peerWithMovingDigest('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(makeDeps({ computeSync, getUserDataVersion: version }));

    serve('digest-B'); // the Mac moved…
    serve('digest-A'); // …and moved back, so its body is again the one we merged
    version.mockReturnValue(8);
    const deps = makeDeps({ computeSync, getUserDataVersion: version, pushDb: jest.fn().mockResolvedValue(true) });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('should still deliver shared-circle contributions on a pass that skips the download', async () => {
    // The relay tables ride NO snapshot, so the whole-DB push is the only way they cross. The skip path
    // pushes unconditionally, so they travel — and the fingerprint it records is the same watermark the
    // auto-apply gate consults, so the two paths can't disagree about what the desktop holds.
    const { computeSync } = servingDigestWithProbe('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(
      makeDeps({ computeSync, getUserDataVersion: version, readRelayFingerprint: () => 'relay-A' }),
    );

    version.mockReturnValue(8);
    const deps = makeDeps({
      computeSync,
      getUserDataVersion: version,
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(deps);

    expect(deps.pushDb).toHaveBeenCalledWith(
      { host: 'h', port: 1, token: 'tok' },
      { yield: expect.any(Function) },
    );
  });

  it('should record the delivered relay fingerprint, so a later auto-apply pass can skip its push', async () => {
    // The bookkeeping half of the case above: a push from the skip path is a real delivery, so the shared
    // watermark must learn from it exactly as the auto-apply return leg does.
    const { computeSync } = servingDigestWithProbe('digest-A');
    const version = jest.fn<number, []>().mockReturnValue(7);
    await runPairedCallHome(
      makeDeps({
        computeSync,
        getUserDataVersion: version,
        pushDb: jest.fn().mockResolvedValue(false), // nothing proven yet
        readRelayFingerprint: () => 'relay-A',
      }),
    );

    version.mockReturnValue(8);
    await runPairedCallHome(
      makeDeps({
        computeSync,
        getUserDataVersion: version,
        pushDb: jest.fn().mockResolvedValue(true), // the skip path delivers relay-A
        readRelayFingerprint: () => 'relay-A',
      }),
    );

    // A desktop-only pass now finds the desktop provably current on the relay rows, so it skips its push.
    version.mockReturnValue(9);
    const desktopOnlyPass = makeDeps({
      computeSync: jest.fn().mockResolvedValue({
        digest: 'digest-C',
        result: { merged: { ...emptySnapshot(), people: [person('p1')] }, conflicts: [], stats: emptyStats },
        remote: { ...emptySnapshot(), people: [person('p1')] },
        local: emptySnapshot(),
        resolved: { host: 'h', port: 1, token: 'tok' },
      }),
      pushDb: jest.fn().mockResolvedValue(true),
      readRelayFingerprint: () => 'relay-A',
    });
    await runPairedCallHome(desktopOnlyPass);

    expect(desktopOnlyPass.pushDb).not.toHaveBeenCalled();
  });
});

/**
 * THE MEMO IS SCOPED TO THE DATABASE AND PAIRING IT DESCRIBES — the data-loss regression.
 *
 * The unchanged-payload memo does not say "digest D exists". It says THIS DATABASE is the merge of the
 * body that digests to D, as agreed with THIS MAC. It is module-scoped, so it survives anything short of
 * a JS reload — and two routine user actions falsify it without one:
 *
 *   - Settings ▸ Reset app (`resetDatabaseSync`) wipes every table, the pairing record included;
 *   - Settings ▸ Unpair (`clearPairedDesktop`) deletes the pairing record.
 *
 * Neither can reach module state and neither reloads the bundle. So the user erases their data (or
 * unpairs), pairs to the same Mac again, and a foreground call-home fires in the window BEFORE
 * `import.tsx` reaches `seedMergedDigestForFreshPair`. The stale memo matches the Mac's unchanged
 * digest, the pull is skipped on the strength of a merge that no longer exists, the re-seed's writes
 * have moved the local counter — and the pass takes the `pushed-only` branch, handing the Mac the
 * WIPED database, which `hydrateFromBytes` applies wholesale. The Mac's data is gone.
 *
 * The pull short-circuit that reaches this branch is correct and worth keeping: a matching digest really
 * does prove the Mac holds nothing we have not merged. What was missing is that the proof is only about
 * the database that did the merging. Binding the memo to the (local database × pairing) it was
 * established under is self-enforcing — erase, unpair, re-pair and pair-to-a-different-Mac each move the
 * scope on their own — where clearing the memo from each call site would have to be remembered by every
 * future one.
 *
 * The last case below is the load-bearing control: the optimisation must survive the fix.
 */
describe('runPairedCallHome — the memo is scoped to the database and pairing it describes', () => {
  beforeEach(() => {
    resetUnchangedMemoForTests();
    resetLocalDbGenerationForTests();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  });

  /** A converged first pass: pulls the body once and leaves the memo naming digest `D`. */
  async function establishMemo(computeSync: jest.Mock): Promise<void> {
    await runPairedCallHome(makeDeps({ computeSync }));
    expect(readUnchangedMemoForTests().digest).toBe('D');
  }

  it('does NOT skip the pull after an ERASE and re-pair in the same JS session', async () => {
    // The data-loss case. Before the fix this pass returned `pushed-only` and uploaded the wiped
    // database to a Mac that had not changed at all.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    // Settings ▸ Reset app, as this module can observe it: the database is replaced (`resetDatabaseSync`
    // announces that through `noteLocalDatabaseReplaced`), the pairing record goes with every other table,
    // and re-seeding first-launch sample data moves the user-data counter. No JS reload anywhere.
    noteLocalDatabaseReplaced();
    clearPairedDesktop();
    mockStore.userDataVersion = 42;
    // …and the user pairs to the SAME Mac again. The LAN token belongs to the desktop, so it is
    // unchanged — only the pairing timestamp distinguishes this from the pairing that did the merging.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 2 });

    const deps = makeDeps({ computeSync });
    const outcome = await runPairedCallHome(deps);

    // The harm first: the wiped database must never be handed to the Mac.
    expect(outcome).not.toEqual({ status: 'pushed-only' });
    expect(deps.pushDb).not.toHaveBeenCalled();
    // And the Mac's body came DOWN instead, so the phone re-learns what it just erased.
    expect(transfers.count).toBe(2);
  });

  it('does NOT skip the pull after an UNPAIR and re-pair to the same Mac', async () => {
    // Same hole, reached without destroying anything: unpairing deletes the record, so the pairing that
    // vouched for the memo is gone even though the digest on the wire is unchanged. Driven through the
    // REAL `clearPairedDesktop` / `writePairedDesktop` rather than a stand-in.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    clearPairedDesktop();
    mockStore.userDataVersion = 7;
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 2 });

    const deps = makeDeps({ computeSync });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).not.toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(2);
  });

  it('does NOT skip the pull when the phone pairs to a DIFFERENT Mac', async () => {
    // No unpair at all — scanning another Mac's QR upserts straight over the record. Nothing the phone
    // merged from the first Mac says anything about what the second one holds, so the memo cannot gate
    // this pass.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    mockStore.userDataVersion = 3;
    writePairedDesktop({ host: 'other-mac', port: 2, token: 'other-token', pairedAt: 2 });

    const deps = makeDeps({ computeSync });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).not.toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(2);
  });

  it('does NOT skip the pull when the DATABASE is replaced under an unchanged pairing', async () => {
    // The `mode=fulldb` shape (`installDatabaseBytes`), and the reason the database generation is a
    // separate component of the scope. That path swaps the whole file — the peer's `paired_desktop` row
    // included — and only its CALLER (`ingestFullDbFromLan`) reloads the bundle afterwards. A reload that
    // fails, or an injected one, leaves this process holding a swapped database and a live memo about the
    // previous one, with nothing in the pairing record necessarily different.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    noteLocalDatabaseReplaced();
    mockStore.userDataVersion = 11;

    const deps = makeDeps({ computeSync });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).not.toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(2);
  });

  it('re-arms as soon as the fresh pairing seeds its own digest, so a re-pair costs ONE pull', async () => {
    // The fix must not degrade into "a re-pair permanently disables the fast path". `import.tsx` seeds
    // the digest it just merged right after writing the pairing, and that seed is scoped to the NEW
    // pairing — so the pass that follows probes and skips exactly as it did before the re-pair.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    clearPairedDesktop();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 2 });
    seedMergedDigestForFreshPair('D');

    const outcome = await runPairedCallHome(makeDeps({ computeSync }));

    expect(outcome).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1); // no second body ever crossed the wire
  });

  it('refuses to arm a memo it cannot scope — a seed with no pairing on disk', async () => {
    // `seedMergedDigestForFreshPair` is documented to run AFTER the pairing is written. Called the other
    // way round there is nothing to bind the claim to, and an unscoped memo is the exact hazard here — so
    // it clears the memo instead of recording one the next pass would trust.
    const { computeSync } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    clearPairedDesktop();
    seedMergedDigestForFreshPair('D');

    expect(readUnchangedMemoForTests()).toEqual({ digest: null, version: null });
  });

  it('STILL skips the pull and still pushes for an ordinary local edit against the same Mac', async () => {
    // THE CONTROL, and the reason this fix is a scope check rather than a retreat to "re-pull whenever
    // the counter moved". The 1.4.24 optimisation is exactly this case — same database, same pairing, a
    // real local edit, a Mac that has not moved — and it must keep skipping the ~23.9MB download while
    // still carrying the edit up.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    mockStore.userDataVersion = 5; // a genuine local edit, nothing else changed

    const deps = makeDeps({ computeSync, pushDb: jest.fn().mockResolvedValue(true) });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1); // the body was NOT re-downloaded
    expect(deps.pushDb).toHaveBeenCalled(); // and the edit still went up
  });

  it('STILL skips the whole pass for an idle foreground against the same Mac', async () => {
    // The other half of the optimisation: nothing local moved either, so the pass does no work at all.
    // A scope check that fired spuriously would show up here first.
    const { computeSync, transfers } = servingDigestWithProbe('D');
    await establishMemo(computeSync);

    const deps = makeDeps({ computeSync });
    const outcome = await runPairedCallHome(deps);

    expect(outcome).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
    expect(deps.pushDb).not.toHaveBeenCalled();
  });
});
