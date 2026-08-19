/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import ImportFromMac from './import';

// The import route reaches the theme/repository through the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Params are swapped per-test so we can exercise both the routine (message CSV) and destructive
// (mode=fulldb) launches. `useRouter` is stubbed so the "Cancel"/"Done" actions are inert.
let mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), canGoBack: () => false, replace: jest.fn() }),
}));

const mockIngestFullDb = jest.fn().mockResolvedValue({ bytes: 10 });
const mockComputeDeviceSync = jest.fn();
// The apply is now SPLIT: `computeDeviceMerge` runs the pure union (cheap, up front) and
// `commitDeviceSync` writes the merged snapshot to the DB (heavy, deferred to after paint).
const mockComputeDeviceMerge = jest.fn();
const mockCommitDeviceSync = jest.fn();
const mockStartFullDbServer = jest
  .fn()
  .mockResolvedValue({ host: '10.0.0.9', port: 6000, token: 'ptok', deepLink: null, stop: jest.fn() });
const mockRequestPeerConverge = jest.fn().mockResolvedValue(true);
jest.mock('@/lib/db-handoff', () => ({
  ingestFullDbFromLan: (...args: unknown[]) => mockIngestFullDb(...args),
  computeDeviceSync: (...args: unknown[]) => mockComputeDeviceSync(...args),
  computeDeviceMerge: (...args: unknown[]) => mockComputeDeviceMerge(...args),
  commitDeviceSync: (...args: unknown[]) => mockCommitDeviceSync(...args),
  startFullDbServer: (...args: unknown[]) => mockStartFullDbServer(...args),
  requestPeerConverge: (...args: unknown[]) => mockRequestPeerConverge(...args),
}));

const emptyStats = {
  peopleLocal: 1,
  peopleRemote: 1,
  peopleMerged: 2,
  peopleAdded: 2,
  peopleImported: 1,
  peopleDeduped: 0,
  suppressedMerged: 0,
  touchpointsMerged: 0,
  notesConcatenated: 0,
  circleDifferences: 0,
  circlesKeptLocal: 0,
  circlesFromRemote: 0,
};

const mockImportMessages = jest.fn().mockResolvedValue({ added: 2, updated: 1 });
jest.mock('@/lib/messages-handoff', () => ({
  importMessagesFromMac: (...args: unknown[]) => mockImportMessages(...args),
}));

// A completed sync is logged into Settings ▸ Import history from the deferred apply. Mock the recorder
// so these tests can assert WHEN it fires (and that it fires exactly once) without touching the DB.
const mockRecordDeviceSync = jest.fn<Promise<void>, unknown[]>(() => Promise.resolve());
jest.mock('@/lib/sync-history', () => ({
  recordDeviceSync: (...args: unknown[]) => mockRecordDeviceSync(...args),
}));

// Pairing is now AUTOMATIC on a successful connect (no opt-in prompt): the screen persists the pairing
// record unconditionally. Mock the helper so the flow can be asserted without a DB.
const mockWritePairedDesktop = jest.fn();
jest.mock('@/lib/paired-desktop', () => ({
  writePairedDesktop: (...args: unknown[]) => mockWritePairedDesktop(...args),
}));

// After a fresh-pair merge+apply the screen seeds the paired call-home digest probe. Mock the helper so
// the wiring is assertable without dragging the call-home module graph into this route test.
const mockSeedMergedDigestForFreshPair = jest.fn();
jest.mock('@/lib/paired-callhome', () => ({
  seedMergedDigestForFreshPair: (...args: unknown[]) => mockSeedMergedDigestForFreshPair(...args),
}));

// A completed pairing records "we just synced successfully" into the shared recency signal so the very
// next paired call-home doesn't re-probe (and falsely warn about) a Mac still finishing this converge.
// Mock it so the wiring is assertable without pulling the shared module's state across route tests.
const mockMarkSyncSuccess = jest.fn();
jest.mock('@/lib/sync-recency', () => ({
  markSyncSuccess: (...args: unknown[]) => mockMarkSyncSuccess(...args),
}));

// A pairing that completes end to end is one of the app's earned moments to ask for an App Store
// review. The policy (cooldown, yearly cap, day-one guard) is `lib/store-review`'s and is tested
// there; mocked here so this file asserts only WHICH pairing outcomes reach it.
const mockNoteDevicePaired = jest.fn();
jest.mock('@/lib/store-review', () => ({
  noteDevicePaired: () => mockNoteDevicePaired(),
}));

/** A local/merged snapshot pair with a known row-count delta. */
const snapshot = (people: number, circles: number, touchpoints: number) => ({
  people: new Array(people).fill({}),
  circles: new Array(circles).fill({}),
  touchpoints: new Array(touchpoints).fill({}),
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

// The optimistic advance defers the heavy commit + converge to `requestAnimationFrame`. Most tests
// only care about the END state, so by default we run the frame callback SYNCHRONOUSLY (the deferred
// work completes within the same act()). Tests that assert the OPTIMISTIC GAP (advance visible before
// the write) install `deferFrames()` instead and drive it explicitly with `flushFrame()`.
let flushFrame: (() => void) | null = null;

function runFramesSync(): void {
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(((cb: FrameRequestCallback) => {
    cb(0);
    return 0 as unknown as number;
  }) as typeof requestAnimationFrame);
}

function deferFrames(): void {
  flushFrame = null;
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(((cb: FrameRequestCallback) => {
    flushFrame = () => cb(0);
    return 0 as unknown as number;
  }) as typeof requestAnimationFrame);
}

/** Render the screen inside act(), flushing the mount effect. */
async function renderScreen(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ImportFromMac />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** True when any rendered <Text> node's joined string content matches `re`. */
function hasText(tree: TestRenderer.ReactTestRenderer, re: RegExp): boolean {
  return tree.root
    .findAll((node) => typeof node.type === 'string' && (node.type as string) === 'Text')
    .some((t) => {
      const kids = t.props.children;
      const text = Array.isArray(kids) ? kids.join('') : String(kids ?? '');
      return re.test(text);
    });
}

/** Find a Pressable (Button) whose rendered text descendants match `label`. */
function findButton(tree: TestRenderer.ReactTestRenderer, label: RegExp): ReactTestInstance | undefined {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((node) => {
      const texts = node.findAll(
        (child) => typeof child.type === 'string' && (child.type as string) === 'Text',
      );
      return texts.some((t) => {
        const kids = t.props.children;
        const text = Array.isArray(kids) ? kids.join('') : String(kids ?? '');
        return label.test(text);
      });
    });
}

/** Find a Pressable (button) by its accessibilityLabel — needed to disambiguate the per-person
 *  option ("This device: <circle>") from the bulk "Use this device for everyone" button, which share
 *  the visible text "This device". */
function findByLabel(tree: TestRenderer.ReactTestRenderer, label: RegExp): ReactTestInstance | undefined {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((node) => typeof node.props.accessibilityLabel === 'string' && label.test(node.props.accessibilityLabel));
}

/**
 * Find any Pressable (incl. dialog buttons that don't set accessibilityRole) by its Text label.
 * Multiple ancestors (e.g. a modal backdrop that also has an onPress) can contain the label as a
 * descendant, so pick the MOST SPECIFIC pressable — the one with the fewest Text descendants (the
 * actual button carries just its own label).
 */
function findPressableByText(
  tree: TestRenderer.ReactTestRenderer,
  label: RegExp,
): ReactTestInstance | undefined {
  const textsOf = (node: ReactTestInstance) =>
    node.findAll((child) => typeof child.type === 'string' && (child.type as string) === 'Text');
  const matches = tree.root
    .findAll((node) => typeof node.props?.onPress === 'function')
    .filter((node) =>
      textsOf(node).some((t) => {
        const kids = t.props.children;
        const text = Array.isArray(kids) ? kids.join('') : String(kids ?? '');
        return label.test(text);
      }),
    );
  return matches.sort((a, b) => textsOf(a).length - textsOf(b).length)[0];
}

describe('ImportFromMac route', () => {
  beforeEach(() => {
    mockIngestFullDb.mockClear();
    mockImportMessages.mockClear();
    mockComputeDeviceSync.mockReset();
    mockComputeDeviceMerge.mockReset();
    mockCommitDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockWritePairedDesktop.mockClear();
    mockSeedMergedDigestForFreshPair.mockClear();
    mockMarkSyncSuccess.mockClear();
    mockParams = {};
    // Default: run the deferred (post-paint) commit + converge synchronously within the same act().
    runFramesSync();
    // A no-conflict sync now applies + converges after mount, scheduling the 60s server keep-alive
    // timer. Fake timers keep that pending timer from firing (and logging) after the test ends;
    // afterEach switches back to real timers, discarding it. Promise microtasks still flush.
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should run the routine message import immediately (no destructive gate)', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok' };

    await renderScreen();

    expect(mockImportMessages).toHaveBeenCalledTimes(1);
    expect(mockIngestFullDb).not.toHaveBeenCalled();
  });

  it('should NOT overwrite the phone on a mode=fulldb scan until the user confirms', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'fulldb' };

    const tree = await renderScreen();

    // The destructive ingest must not have fired just from scanning.
    expect(mockIngestFullDb).not.toHaveBeenCalled();
    // A confirmation button is presented instead.
    const confirm = findButton(tree, /Replace all data on this phone/i);
    expect(confirm).toBeDefined();
  });

  it('should overwrite the phone only after the explicit destructive confirmation', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'fulldb' };

    const tree = await renderScreen();
    const confirm = findButton(tree, /Replace all data on this phone/i);

    await act(async () => {
      confirm?.props.onPress();
    });

    expect(mockIngestFullDb).toHaveBeenCalledTimes(1);
    expect(mockIngestFullDb).toHaveBeenCalledWith({ host: '10.0.0.2', port: '5555', token: 'tok' });
  });

  it('should apply the union immediately (no redundant review summary) when a no-conflict sync scan mounts', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const local = { people: [] };
    const remote = { people: [] };
    const merged = { people: [] };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged },
      local,
      remote,
    });

    await renderScreen();

    // `hosts` is [] here (the QR carried no candidate list), preserving the single-host happy path.
    expect(mockComputeDeviceSync).toHaveBeenCalledWith({ host: '10.0.0.2', port: '5555', token: 'tok', hosts: [] });
    // A conflict-free sync no longer shows a pre-apply "Everything's up to date" summary. The union
    // was already computed by `computeDeviceSync`, so we advance and commit its merged snapshot
    // (no re-merge). The convergence loop then kicks off.
    expect(mockComputeDeviceMerge).not.toHaveBeenCalled();
    expect(mockCommitDeviceSync).toHaveBeenCalledWith(merged);
    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
  });

  it('should seed the call-home digest probe from the pulled body after a fresh-pair sync', async () => {
    // A completed pairing must prime the digest probe so the FIRST automatic call-home can skip the full
    // ~23.9MB seeding pull. The screen seeds the digest of the EXACT body it just merged (the same value
    // `/sync-digest.json` reports) via `seedMergedDigestForFreshPair`.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
      digest: 'abc-123',
    });

    await renderScreen();

    expect(mockSeedMergedDigestForFreshPair).toHaveBeenCalledWith('abc-123');
  });

  it('should record a successful sync after a fresh pair so the next call-home does not falsely warn', async () => {
    // The false-negative fix: a completed pairing/converge marks "we just synced" into the shared recency
    // signal. Without it, the immediate post-pairing call-home would probe the Mac while it is still busy
    // applying this converge, time out, and show a false "Couldn't reach your Mac".
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    await renderScreen();

    expect(mockMarkSyncSuccess).toHaveBeenCalledTimes(1);
  });

  it('should land on a single final "combined" screen after a no-conflict sync', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    const tree = await renderScreen();

    // The convergence return hop ran and the terminal screen is the "combined" one — with no separate
    // "Everything's up to date" summary preceding it.
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
    expect(hasText(tree, /combined/i)).toBe(true);
    expect(hasText(tree, /Everything's up to date/i)).toBe(false);
    // Always states what happened to circles, even with nothing to resolve — never a silent mystery.
    expect(hasText(tree, /Circles: both devices already agreed/i)).toBe(true);
  });

  it('should parse a hosts= candidate list from the QR and forward the routable IPs to the sync', async () => {
    // The desktop now offers several LAN IPs; the screen parses them (dropping non-routable ones) and
    // hands them to computeDeviceSync so the primary host's failure can retry each candidate.
    mockParams = {
      host: '10.99.0.1',
      port: '5555',
      token: 'tok',
      mode: 'syncdevices',
      hosts: '10.99.0.1,192.168.1.20,169.254.1.1',
    };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    await renderScreen();

    expect(mockComputeDeviceSync).toHaveBeenCalledWith({
      host: '10.99.0.1',
      port: '5555',
      token: 'tok',
      hosts: ['10.99.0.1', '192.168.1.20'], // 169.254.x link-local dropped as non-routable
    });
  });

  it('should close the loop against the RESOLVED host (mDNS-discovered when the QR host was stale)', async () => {
    // The QR baked in an unroutable host (10.99.0.1); computeDeviceSync recovered via mDNS and reports
    // the reachable coords it actually pulled from. The converge return hop must target THOSE, not the
    // stale QR host — otherwise a recovered pull would still fail to close the loop.
    mockParams = { host: '10.99.0.1', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
      resolved: { host: '192.168.1.42', port: 6060, token: 'tok' },
    });

    await renderScreen();

    // A no-conflict sync applies + closes the loop after mount (no summary gate). The scanner stands up
    // its own LAN server (now serving the union) and calls the peer's /sync-converge with the RESOLVED
    // desktop coords + its own coords so BOTH devices converge.
    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledWith(
      { host: '192.168.1.42', port: 6060, token: 'tok' },
      { host: '10.0.0.9', port: 6000, token: 'ptok' },
    );
  });

  it('should fall back to the QR coords for the converge hop when no resolved coords are reported', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    await renderScreen();

    expect(mockRequestPeerConverge).toHaveBeenCalledWith(
      { host: '10.0.0.2', port: '5555', token: 'tok' },
      { host: '10.0.0.9', port: 6000, token: 'ptok' },
    );
  });

  it('should keep serving the union after converge (surviving unmount) so the desktop can finish pulling, then stop after the grace window', async () => {
    // Regression for "nothing reaches the desktop / stuck at N": the desktop ACKs /sync-converge and
    // pulls our /db.sqlite ASYNCHRONOUSLY. If we tore the scanner server down when the user taps Done
    // (unmount), that in-flight pull would abort and the desktop would keep its pre-sync DB. So the
    // server must OUTLIVE this screen for a grace window, then close itself.
    const stop = jest.fn();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });
    mockStartFullDbServer.mockResolvedValue({ host: '10.0.0.9', port: 6000, token: 'ptok', deepLink: null, stop });
    mockRequestPeerConverge.mockResolvedValue(true);

    const tree = await renderScreen();

    // A no-conflict sync applies + converges after mount. The server is still up. Unmounting (user left
    // the screen) must NOT stop it while the desktop's pull could still be running.
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.unmount();
    });
    expect(stop).not.toHaveBeenCalled();

    // The deferred teardown closes the server only once the grace window elapses.
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('should show the summary with a "Review circle choices" button when a sync scan has conflicts', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local: { people: [] },
      remote: { people: [] },
    });

    const tree = await renderScreen();

    // Step 1 is the summary; nothing applied yet, and the button advances to the resolver.
    expect(mockComputeDeviceMerge).not.toHaveBeenCalled();
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
    expect(mockComputeDeviceSync).toHaveBeenCalledTimes(1);
    const review = findButton(tree, /Review circle choices/i);
    expect(review).toBeDefined();
  });

  it('should advance from the summary to the UPFRONT structure choice (still NOT applying) when conflicts exist', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local: { people: [], circles: [{ key: 'inner', label: 'Inner', position: 0 }] },
      remote: { people: [], circles: [{ key: 'middle', label: 'Middle', position: 1 }] },
    });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });

    // The upfront circle-structure decision is shown (not the per-person list yet), and nothing is
    // applied — the whole-device choice or a fall-through to "Decide per person" comes next.
    const keepThisPhone = findButton(tree, /Keep this phone.s grouping/i);
    const decidePerPerson = findButton(tree, /Decide per person/i);
    expect(keepThisPhone).toBeDefined();
    expect(decidePerPerson).toBeDefined();
    expect(mockComputeDeviceMerge).not.toHaveBeenCalled();
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
  });

  it('should apply a whole-device grouping and SKIP the per-person list when a structure choice is made', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    const local = { people: [], circles: [{ key: 'inner', label: 'Inner', position: 0 }] };
    const remote = { people: [], circles: [{ key: 'middle', label: 'Middle', position: 1 }] };
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts, stats: emptyStats }, local, remote });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    // The choice computes a GLOBAL "use this device" resolution and closes the loop — the per-person
    // resolver is never shown.
    expect(mockComputeDeviceMerge).toHaveBeenCalledWith(local, remote, { '*': 'local' });
    const resolver = findButton(tree, /Keep these choices/i);
    expect(resolver).toBeUndefined();
    expect(hasText(tree, /combined/i)).toBe(true);
  });

  it('should open the per-person resolver only when "Decide per person" is chosen', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Decide per person/i)?.props.onPress();
    });

    // Now the per-person resolver is shown; apply still waits on the user's individual choices.
    const keep = findButton(tree, /Keep these choices/i);
    expect(keep).toBeDefined();
    expect(mockComputeDeviceMerge).not.toHaveBeenCalled();
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
  });

  it('should trigger the peer-converge return hop after a WHOLE-DEVICE structure choice (parity with the no-conflict path)', async () => {
    // A conflict-resolved sync MUST close the loop back to the desktop exactly like a clean sync does —
    // otherwise the phone merges locally but the desktop keeps its old circles (the reported bug). This
    // asserts the structure-choice submit path stands up the scanner's LAN server AND calls the peer's
    // /sync-converge, mirroring the no-conflict assertions above.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'close', locked: null, suggested: null },
    ];
    const local = { people: [], circles: [] };
    const remote = { people: [], circles: [] };
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts, stats: emptyStats }, local, remote });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledWith(
      { host: '10.0.0.2', port: '5555', token: 'tok' },
      { host: '10.0.0.9', port: 6000, token: 'ptok' },
    );
  });

  it('should trigger the peer-converge return hop after PER-PERSON conflict resolution (parity with the no-conflict path)', async () => {
    // The exact reported scenario: the user resolves a per-person circle conflict and submits. This must
    // apply the union with the user's picks AND close the convergence loop (stand up the LAN server +
    // call /sync-converge) so the desktop pulls the merged DB — identical to a no-conflict sync.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'email:a@x.com', name: 'Alex', localCircle: 'inner', remoteCircle: 'close', locked: null, suggested: null },
    ];
    const local = { people: [], circles: [] };
    const remote = { people: [], circles: [] };
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts, stats: emptyStats }, local, remote });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Decide per person/i)?.props.onPress();
    });
    // Pick "This device" (→ 'local' = INNER) for the one conflict, then submit.
    await act(async () => {
      findByLabel(tree, /^This device:/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep these choices/i)?.props.onPress();
    });

    // The user's per-person INNER pick is applied…
    expect(mockComputeDeviceMerge).toHaveBeenCalledWith(local, remote, { 'email:a@x.com': 'local' });
    // …AND the return hop fires so the desktop converges (the whole point of the fix).
    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
  });
});

describe('ImportFromMac ▸ optimistic advance', () => {
  beforeEach(() => {
    mockComputeDeviceSync.mockReset();
    mockComputeDeviceMerge.mockReset();
    mockCommitDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockParams = {};
    // Default to synchronous frames; the gap-observing tests override with `deferFrames()`.
    runFramesSync();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Drive the per-person resolver to a single submitted choice, deferring the post-paint frame. */
  async function resolveOneConflict(tree: TestRenderer.ReactTestRenderer): Promise<void> {
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Decide per person/i)?.props.onPress();
    });
    await act(async () => {
      findByLabel(tree, /^This device:/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep these choices/i)?.props.onPress();
    });
  }

  const oneConflict = [
    { key: 'email:a@x.com', name: 'Alex', localCircle: 'inner', remoteCircle: 'close', locked: null, suggested: null },
  ];

  it('should advance to the "combined" summary BEFORE the heavy local commit runs', async () => {
    // The core UX fix: tapping "Keep these choices" must paint the summary on the next frame while the
    // expensive SQLite write is deferred to AFTER paint — so the tap never freezes.
    deferFrames();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await resolveThenReturn();

    // Advanced already: the pure merge was computed but the DB write has NOT run yet (it's queued for
    // the next frame). The user is already looking at the accurate "Paired" summary.
    expect(mockComputeDeviceMerge).toHaveBeenCalledTimes(1);
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
    expect(hasText(tree, /Paired/)).toBe(true);

    // Now the frame fires: the heavy commit runs post-paint.
    await act(async () => {
      flushFrame?.();
    });
    expect(mockCommitDeviceSync).toHaveBeenCalledTimes(1);
  });

  /** Set up a per-person resolve and stop with the submit deferred (frame not yet flushed). */
  async function resolveThenReturn(): Promise<TestRenderer.ReactTestRenderer> {
    const tree = await renderScreen();
    await resolveOneConflict(tree);
    return tree;
  }

  it('should land on the ERROR phase (never a false "combined") when the deferred commit throws', async () => {
    deferFrames();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });
    mockCommitDeviceSync.mockImplementation(() => {
      throw new Error('disk full');
    });

    const tree = await resolveThenReturn();

    // Optimistically "Paired" for one frame…
    expect(hasText(tree, /Paired/)).toBe(true);

    // …but the post-paint commit fails, so we correct to the error screen and NEVER leave it reading
    // as a success. The converge hop must not run against an un-committed DB.
    await act(async () => {
      flushFrame?.();
    });
    expect(hasText(tree, /Something went/i)).toBe(true);
    expect(hasText(tree, /Paired/)).toBe(false);
    expect(hasText(tree, /combined/i)).toBe(false);
    expect(mockStartFullDbServer).not.toHaveBeenCalled();
    expect(mockRequestPeerConverge).not.toHaveBeenCalled();
  });

  it('should fire the converge return hop AFTER the optimistic advance and settle pending → ok', async () => {
    deferFrames();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });
    mockRequestPeerConverge.mockResolvedValue(true);

    const tree = await resolveThenReturn();

    // Pending combine shown up front; converge has NOT run yet (deferred with the commit).
    expect(mockRequestPeerConverge).not.toHaveBeenCalled();
    expect(hasText(tree, /Combining onto your other device/i)).toBe(true);

    // Frame fires → commit + converge run; the ack settles the screen to the "both devices" copy.
    await act(async () => {
      flushFrame?.();
    });
    expect(mockCommitDeviceSync).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
    expect(hasText(tree, /^Paired$/)).toBe(true);
    expect(hasText(tree, /holds the same combined data/i)).toBe(true);
  });

  it('should NOT apply twice when "Keep these choices" is double-tapped', async () => {
    // Submit is now async (advance now, write next frame). A fast second tap before the resolver
    // unmounts must not hand the union off — and must not commit — a second time.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Decide per person/i)?.props.onPress();
    });
    await act(async () => {
      findByLabel(tree, /^This device:/i)?.props.onPress();
    });
    // Two synchronous taps on the same rendered button instance, before the screen re-renders away.
    await act(async () => {
      const keep = findButton(tree, /Keep these choices/i);
      keep?.props.onPress();
      keep?.props.onPress();
    });

    // The union is computed + committed exactly once despite the double tap.
    expect(mockComputeDeviceMerge).toHaveBeenCalledTimes(1);
    expect(mockCommitDeviceSync).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
  });

  it('should show a disabled "Finishing…" action while the deferred commit runs, then flip to an instant "Done"', async () => {
    // The reported freeze: the heavy `commitDeviceSync` transaction blocks the JS thread right as the
    // "Paired" screen appears, so a "Done" tap during it sits dead in the queue for seconds. While the
    // commit is still in flight the primary action must be a DISABLED "Finishing…" (honest feedback,
    // un-tappable) — only becoming a live "Done" once the transaction completes and the thread is free.
    deferFrames();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    const tree = await renderScreen();

    // Optimistic "Paired" screen painted, commit still queued for the next frame: the action is a
    // disabled "Finishing…" and there is no tappable "Done" yet.
    const finishing = findButton(tree, /Finishing/i);
    expect(finishing).toBeDefined();
    expect(finishing?.props.accessibilityState.disabled).toBe(true);
    expect(findButton(tree, /^Done$/)).toBeUndefined();
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();

    // Post-paint frame fires → the heavy commit runs and the action flips to an enabled "Done".
    await act(async () => {
      flushFrame?.();
    });
    expect(mockCommitDeviceSync).toHaveBeenCalledTimes(1);
    const done = findButton(tree, /^Done$/);
    expect(done).toBeDefined();
    expect(done?.props.accessibilityState.disabled).toBeFalsy();
    expect(findButton(tree, /Finishing/i)).toBeUndefined();
  });
});

describe('ImportFromMac ▸ recording the sync in Import history', () => {
  beforeEach(() => {
    mockComputeDeviceSync.mockReset();
    mockComputeDeviceMerge.mockReset();
    mockCommitDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockParams = {};
    runFramesSync();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should log the completed sync with the pre-merge snapshot and the applied union', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const local = snapshot(4214, 8, 5142);
    const remote = snapshot(3, 8, 700);
    const merged = snapshot(4215, 8, 5787);
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged },
      local,
      remote,
    });

    await renderScreen();

    // Deltas are derived downstream from these two snapshots — "1 person added · 645 new touchpoints".
    expect(mockRecordDeviceSync).toHaveBeenCalledTimes(1);
    expect(mockRecordDeviceSync).toHaveBeenCalledWith(local, merged);
  });

  it('should log exactly one entry for a sync the user resolved conflicts on', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    const local = snapshot(10, 8, 20);
    const merged = snapshot(12, 8, 25);
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local,
      remote: snapshot(4, 8, 9),
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    // The resolver path re-merges before applying, so the sync passes through a longer route — but it
    // still closes the loop ONCE, so the history gains exactly one row.
    expect(mockRecordDeviceSync).toHaveBeenCalledTimes(1);
    expect(mockRecordDeviceSync).toHaveBeenCalledWith(local, merged);
  });

  it('should record nothing when the sync fails before anything is applied', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockRejectedValue(new Error("Couldn't reach your phone"));

    const tree = await renderScreen();

    expect(mockComputeDeviceMerge).not.toHaveBeenCalled();
    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
    expect(mockRecordDeviceSync).not.toHaveBeenCalled();
    expect(hasText(tree, /Something went/i)).toBe(true);
  });

  it('should record nothing while circle conflicts are still unresolved', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local: snapshot(1, 1, 1),
      remote: snapshot(1, 1, 1),
    });

    await renderScreen();

    // Nothing has been committed yet, so there is nothing to log.
    expect(mockRecordDeviceSync).not.toHaveBeenCalled();
  });

  it('should complete the sync even when recording the history entry blows up', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: snapshot(2, 1, 1) },
      local: snapshot(1, 1, 1),
      remote: snapshot(1, 1, 1),
    });
    mockRecordDeviceSync.mockImplementation(() => {
      throw new Error('history write exploded');
    });

    const tree = await renderScreen();

    // The merge was already committed before we tried to log it, so the user still lands on the
    // success screen and the convergence hop still runs.
    expect(mockCommitDeviceSync).toHaveBeenCalledTimes(1);
    expect(hasText(tree, /combined/i)).toBe(true);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
  });
});

describe('ImportFromMac ▸ automatic pairing on connect', () => {
  beforeEach(() => {
    mockComputeDeviceSync.mockReset();
    mockComputeDeviceMerge.mockReset();
    mockCommitDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockWritePairedDesktop.mockClear();
    mockParams = {};
    runFramesSync();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should ALWAYS persist the pairing (with the connect coords + token) on a successful connect', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    await renderScreen();

    expect(mockWritePairedDesktop).toHaveBeenCalledTimes(1);
    expect(mockWritePairedDesktop).toHaveBeenCalledWith({
      host: '10.0.0.2',
      port: '5555',
      token: 'tok',
      peerLabel: 'your Mac',
    });
  });

  it('should pair against the RESOLVED coords when the QR host was recovered via mDNS', async () => {
    mockParams = { host: '10.99.0.1', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
      resolved: { host: '192.168.1.42', port: 6060, token: 'tok' },
    });

    await renderScreen();

    expect(mockWritePairedDesktop).toHaveBeenCalledWith({
      host: '192.168.1.42',
      port: 6060,
      token: 'tok',
      peerLabel: 'your Mac',
    });
  });

  it('should persist the pairing even after the user resolves a circle conflict', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    expect(mockWritePairedDesktop).toHaveBeenCalledTimes(1);
  });

  it('should NOT show any "Keep devices paired?" opt-in prompt (pairing is automatic)', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });

    const tree = await renderScreen();

    expect(hasText(tree, /Keep devices paired\?/i)).toBe(false);
    expect(findPressableByText(tree, /^Keep paired$/i)).toBeUndefined();
    expect(findPressableByText(tree, /^Not now$/i)).toBeUndefined();
  });

  it('should NOT persist a pairing when the connect fails before anything is applied', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockRejectedValue(new Error("Couldn't reach your phone"));

    await renderScreen();

    expect(mockWritePairedDesktop).not.toHaveBeenCalled();
  });

  it('should NOT persist a pairing when the deferred local commit throws', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });
    mockCommitDeviceSync.mockImplementation(() => {
      throw new Error('disk full');
    });

    await renderScreen();

    expect(mockWritePairedDesktop).not.toHaveBeenCalled();
  });
});

describe('ImportFromMac ▸ asking for a review after a completed pairing', () => {
  // Pairing replaced the routine desktop sync as the third review trigger. The sync version could fire
  // off a background pass the user never asked for; this one can only follow work the user deliberately
  // did — find the Mac app, open its Pair devices panel, scan a QR, sit through a merge — and it lands
  // on a screen that reports what they gained. Every case below is about WHICH pairings count as having
  // genuinely succeeded; how often an ask may then be SPENT is `lib/store-review.test.ts`'s.

  beforeEach(() => {
    mockComputeDeviceSync.mockReset();
    mockComputeDeviceMerge.mockReset();
    mockCommitDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockStartFullDbServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: null,
      stop: jest.fn(),
    });
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockWritePairedDesktop.mockClear();
    mockNoteDevicePaired.mockClear();
    mockParams = {};
    runFramesSync();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** A conflict-free sync scan that will merge, commit and converge cleanly. */
  function cleanPairScan(): void {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats, merged: { people: [] } },
      local: { people: [] },
      remote: { people: [] },
    });
  }

  const oneConflict = [
    { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
  ];

  it('should ask for a review once a pairing completes and both devices hold the union', async () => {
    cleanPairScan();

    await renderScreen();

    expect(mockNoteDevicePaired).toHaveBeenCalledTimes(1);
  });

  it('should ask exactly once on the longer path through circle-conflict resolution', async () => {
    // Resolving conflicts is MORE user effort, not less, so it earns the same ask — but the resolver
    // path re-merges before applying, so it must not double-count.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });
    mockComputeDeviceMerge.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    expect(mockNoteDevicePaired).toHaveBeenCalledTimes(1);
  });

  it('should NOT ask when the pairing FAILED before anything was applied', async () => {
    // The screen is showing "Something went wrong". Asking for a review here is the single most
    // reliable way to buy a one-star review.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockRejectedValue(new Error("Couldn't reach your Mac"));

    const tree = await renderScreen();

    expect(hasText(tree, /Something went/i)).toBe(true);
    expect(mockNoteDevicePaired).not.toHaveBeenCalled();
  });

  it('should NOT ask when the local commit failed, however far the pairing had got', async () => {
    cleanPairScan();
    mockCommitDeviceSync.mockImplementation(() => {
      throw new Error('disk full');
    });

    await renderScreen();

    expect(mockNoteDevicePaired).not.toHaveBeenCalled();
  });

  it('should NOT ask when the Mac never acked the converge and the user still has work to do', async () => {
    // This phone IS paired, but the screen is telling the user to go finish combining on their Mac.
    // Handing someone homework is not the moment to ask them for a review.
    cleanPairScan();
    mockRequestPeerConverge.mockResolvedValue(false);

    const tree = await renderScreen();

    expect(mockWritePairedDesktop).toHaveBeenCalledTimes(1);
    expect(hasText(tree, /finish combining it there too/i)).toBe(true);
    expect(mockNoteDevicePaired).not.toHaveBeenCalled();
  });

  it('should NOT ask when the user CANCELLED at the circle-structure step', async () => {
    // Backing out is not a pairing: nothing was committed, nothing was persisted, nothing converged.
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: oneConflict, stats: emptyStats },
      local: { people: [], circles: [] },
      remote: { people: [], circles: [] },
    });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /^Cancel$/i)?.props.onPress();
    });

    expect(mockCommitDeviceSync).not.toHaveBeenCalled();
    expect(mockWritePairedDesktop).not.toHaveBeenCalled();
    expect(mockNoteDevicePaired).not.toHaveBeenCalled();
  });

  it('should NOT ask on the desktop, where the pairing record and the review sheet both do not exist', async () => {
    // The Mac app renders this same route inside its embedded web export. There is no on-device pairing
    // record there and no App Store sheet to show, so the trigger must never reach the policy.
    const originalOS = Platform.OS;
    (Platform as { OS: string }).OS = 'web';
    cleanPairScan();

    try {
      await renderScreen();
    } finally {
      (Platform as { OS: string }).OS = originalOS;
    }

    expect(mockWritePairedDesktop).not.toHaveBeenCalled();
    expect(mockNoteDevicePaired).not.toHaveBeenCalled();
  });
});
