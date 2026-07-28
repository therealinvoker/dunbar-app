/// <reference types="jest" />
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
const mockApplyDeviceSync = jest.fn();
const mockStartFullDbServer = jest
  .fn()
  .mockResolvedValue({ host: '10.0.0.9', port: 6000, token: 'ptok', deepLink: null, stop: jest.fn() });
const mockRequestPeerConverge = jest.fn().mockResolvedValue(true);
jest.mock('@/lib/db-handoff', () => ({
  ingestFullDbFromLan: (...args: unknown[]) => mockIngestFullDb(...args),
  computeDeviceSync: (...args: unknown[]) => mockComputeDeviceSync(...args),
  applyDeviceSync: (...args: unknown[]) => mockApplyDeviceSync(...args),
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

// A completed sync is logged into Settings ▸ Import history from `closeLoop`. Mock the recorder so
// these tests can assert WHEN it fires (and that it fires exactly once) without touching the DB.
const mockRecordDeviceSync = jest.fn<Promise<void>, unknown[]>(() => Promise.resolve());
jest.mock('@/lib/sync-history', () => ({
  recordDeviceSync: (...args: unknown[]) => mockRecordDeviceSync(...args),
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

describe('ImportFromMac route', () => {
  beforeEach(() => {
    mockIngestFullDb.mockClear();
    mockImportMessages.mockClear();
    mockComputeDeviceSync.mockReset();
    mockApplyDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockParams = {};
    // A no-conflict sync now applies + converges on mount, scheduling the 60s server keep-alive timer.
    // Fake timers keep that pending timer from firing (and logging) after the test ends; afterEach
    // switches back to real timers, discarding it. Promise microtasks still flush under fake timers.
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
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
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts: [], stats: emptyStats }, local, remote });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

    const tree = await renderScreen();

    // `hosts` is [] here (the QR carried no candidate list), preserving the single-host happy path.
    expect(mockComputeDeviceSync).toHaveBeenCalledWith({ host: '10.0.0.2', port: '5555', token: 'tok', hosts: [] });
    // A conflict-free sync no longer shows a pre-apply "Everything's up to date" summary followed by a
    // second "combined" screen — the union is applied on mount and the convergence loop kicks off, so
    // the user lands on ONE final screen.
    expect(mockApplyDeviceSync).toHaveBeenCalledWith(local, remote);
    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
  });

  it('should land on a single final "combined" screen after a no-conflict sync', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const local = { people: [] };
    const remote = { people: [] };
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts: [], stats: emptyStats }, local, remote });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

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
      result: { conflicts: [], stats: emptyStats },
      local: { people: [] },
      remote: { people: [] },
    });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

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
      result: { conflicts: [], stats: emptyStats },
      local: { people: [] },
      remote: { people: [] },
      resolved: { host: '192.168.1.42', port: 6060, token: 'tok' },
    });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

    await renderScreen();

    // A no-conflict sync applies + closes the loop on mount (no summary gate). The scanner stands up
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
      result: { conflicts: [], stats: emptyStats },
      local: { people: [] },
      remote: { people: [] },
    });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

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
    jest.useFakeTimers();
    const stop = jest.fn();
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockResolvedValue({
      result: { conflicts: [], stats: emptyStats },
      local: { people: [] },
      remote: { people: [] },
    });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });
    mockStartFullDbServer.mockResolvedValue({ host: '10.0.0.9', port: 6000, token: 'ptok', deepLink: null, stop });
    mockRequestPeerConverge.mockResolvedValue(true);

    const tree = await renderScreen();

    // A no-conflict sync applies + converges on mount. The server is still up. Unmounting (user left the
    // screen) must NOT stop it while the desktop's pull could still be running.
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
    expect(mockApplyDeviceSync).not.toHaveBeenCalled();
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
    expect(mockApplyDeviceSync).not.toHaveBeenCalled();
  });

  it('should apply a whole-device grouping and SKIP the per-person list when a structure choice is made', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    const local = { people: [], circles: [{ key: 'inner', label: 'Inner', position: 0 }] };
    const remote = { people: [], circles: [{ key: 'middle', label: 'Middle', position: 1 }] };
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts, stats: emptyStats }, local, remote });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    // The choice applies a GLOBAL "use this device" resolution and closes the loop — the per-person
    // resolver is never shown.
    expect(mockApplyDeviceSync).toHaveBeenCalledWith(local, remote, { '*': 'local' });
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
    expect(mockApplyDeviceSync).not.toHaveBeenCalled();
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
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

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
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats, merged: { people: [] } });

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
    expect(mockApplyDeviceSync).toHaveBeenCalledWith(local, remote, { 'email:a@x.com': 'local' });
    // …AND the return hop fires so the desktop converges (the whole point of the fix).
    expect(mockStartFullDbServer).toHaveBeenCalledTimes(1);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
  });
});

describe('ImportFromMac ▸ recording the sync in Import history', () => {
  beforeEach(() => {
    mockComputeDeviceSync.mockReset();
    mockApplyDeviceSync.mockReset();
    mockStartFullDbServer.mockClear();
    mockRequestPeerConverge.mockClear();
    mockRequestPeerConverge.mockResolvedValue(true);
    mockRecordDeviceSync.mockClear();
    mockRecordDeviceSync.mockResolvedValue(undefined);
    mockParams = {};
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should log the completed sync with the pre-merge snapshot and the applied union', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    const local = snapshot(4214, 8, 5142);
    const remote = snapshot(3, 8, 700);
    const merged = snapshot(4215, 8, 5787);
    mockComputeDeviceSync.mockResolvedValue({ result: { conflicts: [], stats: emptyStats }, local, remote });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats, merged });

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
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats, merged });

    const tree = await renderScreen();
    await act(async () => {
      findButton(tree, /Review circle choices/i)?.props.onPress();
    });
    await act(async () => {
      findButton(tree, /Keep this phone.s grouping/i)?.props.onPress();
    });

    // The resolver path re-merges before applying, so the sync passes through `applyDeviceSync` on a
    // longer route — but it still closes the loop ONCE, so the history gains exactly one row.
    expect(mockRecordDeviceSync).toHaveBeenCalledTimes(1);
    expect(mockRecordDeviceSync).toHaveBeenCalledWith(local, merged);
  });

  it('should record nothing when the sync fails before anything is applied', async () => {
    mockParams = { host: '10.0.0.2', port: '5555', token: 'tok', mode: 'syncdevices' };
    mockComputeDeviceSync.mockRejectedValue(new Error("Couldn't reach your phone"));

    const tree = await renderScreen();

    expect(mockApplyDeviceSync).not.toHaveBeenCalled();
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
      result: { conflicts: [], stats: emptyStats },
      local: snapshot(1, 1, 1),
      remote: snapshot(1, 1, 1),
    });
    mockApplyDeviceSync.mockReturnValue({ stats: emptyStats, merged: snapshot(2, 1, 1) });
    mockRecordDeviceSync.mockImplementation(() => {
      throw new Error('history write exploded');
    });

    const tree = await renderScreen();

    // The merge was already committed before we tried to log it, so the user still lands on the
    // success screen and the convergence hop still runs.
    expect(mockApplyDeviceSync).toHaveBeenCalledTimes(1);
    expect(hasText(tree, /combined/i)).toBe(true);
    expect(mockRequestPeerConverge).toHaveBeenCalledTimes(1);
  });
});
