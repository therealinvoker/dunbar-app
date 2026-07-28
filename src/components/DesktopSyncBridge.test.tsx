/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { DesktopSyncBridge } from './DesktopSyncBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockMerge = jest.fn();
jest.mock('@/lib/db-merge', () => ({
  ...jest.requireActual('@/lib/db-merge'),
  mergeDatabases: (...a: unknown[]) => mockMerge(...a),
}));

const mockApply = jest.fn();
jest.mock('@/lib/db-handoff', () => ({ applyDeviceSync: (...a: unknown[]) => mockApply(...a) }));

const mockReadLocal = jest.fn(() => ({ people: [] }));
const mockParse = jest.fn((s: string) => JSON.parse(s));
jest.mock('@/lib/sync-devices', () => ({
  readLocalSnapshot: () => mockReadLocal(),
  parseSnapshotPayload: (s: string) => mockParse(s),
}));

const STATS = {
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

const REMOTE_JSON = '{"v":1,"people":[]}';

type SyncBridge = (remoteJson: string) => Promise<typeof STATS>;
const callBridge = (): SyncBridge =>
  (window as unknown as { __dunbarSyncDevices: SyncBridge }).__dunbarSyncDevices;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopSyncBridge />);
  });
  return tree;
}

function findButton(tree: TestRenderer.ReactTestRenderer, label: RegExp): ReactTestInstance | undefined {
  return tree.root
    .findAll((n) => n.props.accessibilityRole === 'button')
    .find((n) => {
      const texts = n.findAll((c) => typeof c.type === 'string' && (c.type as string) === 'Text');
      return texts.some((t) => {
        const kids = t.props.children;
        return label.test(Array.isArray(kids) ? kids.join('') : String(kids ?? ''));
      });
    });
}

describe('DesktopSyncBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockMerge.mockReset();
    mockApply.mockReset();
    mockReadLocal.mockClear();
    mockParse.mockClear();
    delete (window as unknown as { __dunbarSyncDevices?: unknown }).__dunbarSyncDevices;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridge on native', () => {
    Platform.OS = 'ios';

    render();

    expect(callBridge()).toBeUndefined();
  });

  it('should apply immediately and resolve with stats when there are no conflicts', async () => {
    Platform.OS = 'web';
    mockMerge.mockReturnValue({ conflicts: [], stats: STATS });
    mockApply.mockReturnValue({ stats: STATS });
    const tree = render();

    let resolved: typeof STATS | undefined;
    await act(async () => {
      resolved = await callBridge()(REMOTE_JSON);
    });

    expect(mockApply).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual(STATS);
    expect(tree.toJSON()).toBeNull(); // no overlay when nothing to resolve
  });

  it('should show the resolver on conflicts and resolve the promise after the user picks', async () => {
    Platform.OS = 'web';
    const conflicts = [
      { key: 'k1', name: 'Alex', localCircle: 'inner', remoteCircle: 'middle', locked: null, suggested: null },
    ];
    mockMerge.mockReturnValue({ conflicts, stats: STATS });
    mockApply.mockReturnValue({ stats: STATS });
    const tree = render();

    let settled = false;
    await act(async () => {
      void callBridge()(REMOTE_JSON).then(() => {
        settled = true;
      });
    });

    // The union is NOT applied yet — it waits on the user's circle choice.
    expect(mockApply).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    // Pick "this device (Mac)" for all, then keep the choices.
    const useLocal = findButton(tree, /Mac|this device|Use .* for all/i);
    await act(async () => {
      useLocal?.props.onPress();
    });
    const keep = findButton(tree, /Keep|Use these|Done/i);
    await act(async () => {
      keep?.props.onPress();
      await Promise.resolve();
    });

    expect(mockApply).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
  });
});
