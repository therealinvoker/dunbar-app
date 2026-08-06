/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Duplicates from './duplicates';

// Theme + repository reach through to SQLite, which has no native binding under
// Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

// No worklets runtime under Jest — stub the reanimated surface the screen touches
// (the card fade/collapse wrappers) so it renders as a plain View.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  const View = ({
    entering: _entering,
    exiting: _exiting,
    layout: _layout,
    ...props
  }: Record<string, unknown>) => React.createElement(RN.View, props);
  View.displayName = 'AnimatedView';
  return {
    __esModule: true,
    default: { View, createAnimatedComponent: (C: unknown) => C },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
    LinearTransition: { duration: () => ({}) },
  };
});

// The heavy duplicate scan is a hook; feed the screen a controllable fixture.
type Candidate = {
  id: string;
  name: string;
  initials: string;
  circle: string;
  circleLocked: boolean;
  source: string;
  messageCount: number;
  emailCount: number;
  lastContactAt: number;
  survivor: boolean;
  rank: number;
  email?: string;
  phone?: string;
};
type Cluster = { key: string; name: string; confidence: 'high' | 'low'; people: Candidate[] };

let mockClusters: Cluster[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useDuplicateCandidates: () => ({ clusters: mockClusters, loading: false }),
}));

// Spy on the batched merge so tests can assert it runs ONCE for the whole
// selection; keep the rest of the repository real (theme/name-order read through
// it against the no-db path).
const mockMergeBatch = jest.fn(
  async (..._args: unknown[]) => ({ mergedGroups: 0, mergedRecords: 0, failedGroups: 0 }),
);
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  mergePeopleBatch: (...args: unknown[]) => mockMergeBatch(...args),
  mergePeopleWithUndo: jest.fn(async () => undefined),
  mergeAllDuplicateCandidates: jest.fn(async () => 0),
  mergeAllSuggestedCandidates: jest.fn(async () => 0),
  normalizeAllPhones: jest.fn(async () => 0),
  undoMerge: jest.fn(async () => undefined),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const person = (id: string, name: string, extra: Partial<Candidate> = {}): Candidate => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  circle: 'friends',
  circleLocked: false,
  source: 'contacts',
  messageCount: 0,
  emailCount: 0,
  lastContactAt: 0,
  survivor: false,
  rank: 0,
  ...extra,
});

const highCluster = (key: string, name: string, ids: [string, string]): Cluster => ({
  key,
  name,
  confidence: 'high',
  people: [person(ids[0], name, { survivor: true }), person(ids[1], name)],
});

const mounted: TestRenderer.ReactTestRenderer[] = [];

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Duplicates />
      </SafeAreaProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

// A Pressable's accessibility props appear on both the composite and its host
// node, but only the composite carries `onPress`. Matching on `onPress` gives
// exactly one node per widget AND the node we can actually press.
const isPressable = (n: ReactTestInstance): boolean => typeof n.props.onPress === 'function';

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) =>
      isPressable(n) &&
      n.props.accessibilityRole === 'button' &&
      n.props.accessibilityLabel === label,
  );

const buttonsByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      isPressable(n) &&
      n.props.accessibilityRole === 'button' &&
      n.props.accessibilityLabel === label,
  );

// Cluster-level selection checkboxes carry a "Select … for merge" label; the
// per-record checkboxes inside suggested cards do not, so this targets only the
// group checkboxes.
const clusterCheckboxes = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      isPressable(n) &&
      n.props.accessibilityRole === 'checkbox' &&
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Select '),
  );

// Climb from a text node to the nearest ancestor with an onPress (e.g. the
// ConfirmDialog's confirm button, which has no accessibility role).
const pressableWithText = (
  tree: TestRenderer.ReactTestRenderer,
  text: string,
): ReactTestInstance => {
  let node: ReactTestInstance | null = tree.root.find((n) => n.props.children === text);
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`no pressable ancestor for "${text}"`);
  return node;
};

const press = (node: ReactTestInstance): void => {
  act(() => {
    node.props.onPress();
  });
};

beforeEach(() => {
  mockMergeBatch.mockClear();
  mockMergeBatch.mockResolvedValue({ mergedGroups: 0, mergedRecords: 0, failedGroups: 0 });
  mockClusters = [];
});

afterEach(() => {
  // Unmounting fires the screen's cleanup effect, which clears the toast
  // auto-dismiss timer — otherwise a pending setTimeout would setState after the
  // test and trip the "not wrapped in act" warning.
  act(() => {
    while (mounted.length) mounted.pop()?.unmount();
  });
});

describe('Duplicates — batch selection', () => {
  it('should render a selection checkbox on every cluster', () => {
    mockClusters = [
      highCluster('high:a', 'Ann Lee', ['a1', 'a2']),
      highCluster('high:b', 'Ben Ng', ['b1', 'b2']),
    ];

    const tree = render();

    const checkboxes = clusterCheckboxes(tree);

    expect(checkboxes).toHaveLength(2);
  });

  it('should show a pinned toolbar with Select all / Deselect all / Merge selected', () => {
    mockClusters = [highCluster('high:a', 'Ann Lee', ['a1', 'a2'])];

    const tree = render();

    const selectAll = buttonByLabel(tree, 'Select all');
    const deselectAll = buttonByLabel(tree, 'Deselect all');
    const merge = buttonByLabel(tree, 'Merge selected (0)');

    expect(selectAll).toBeTruthy();
    expect(deselectAll).toBeTruthy();
    expect(merge).toBeTruthy();
  });

  it('should keep Merge selected disabled while nothing is selected (neutral state)', () => {
    mockClusters = [highCluster('high:a', 'Ann Lee', ['a1', 'a2'])];

    const tree = render();

    const merge = buttonByLabel(tree, 'Merge selected (0)');

    expect(merge.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('should select every cluster when Select all is tapped', () => {
    mockClusters = [
      highCluster('high:a', 'Ann Lee', ['a1', 'a2']),
      highCluster('high:b', 'Ben Ng', ['b1', 'b2']),
    ];
    const tree = render();

    press(buttonByLabel(tree, 'Select all'));

    const checked = clusterCheckboxes(tree).filter((cb) => cb.props.accessibilityState?.checked);

    expect(checked).toHaveLength(2);
    expect(buttonsByLabel(tree, 'Merge selected (2)')).toHaveLength(1);
  });

  it('should clear the selection when Deselect all is tapped', () => {
    mockClusters = [
      highCluster('high:a', 'Ann Lee', ['a1', 'a2']),
      highCluster('high:b', 'Ben Ng', ['b1', 'b2']),
    ];
    const tree = render();
    press(buttonByLabel(tree, 'Select all'));

    press(buttonByLabel(tree, 'Deselect all'));

    const checked = clusterCheckboxes(tree).filter((cb) => cb.props.accessibilityState?.checked);

    expect(checked).toHaveLength(0);
    expect(buttonsByLabel(tree, 'Merge selected (0)')).toHaveLength(1);
  });

  it('should merge the whole selection in ONE batched call for a small selection', async () => {
    mockClusters = [
      highCluster('high:a', 'Ann Lee', ['a1', 'a2']),
      highCluster('high:b', 'Ben Ng', ['b1', 'b2']),
    ];
    mockMergeBatch.mockResolvedValue({ mergedGroups: 2, mergedRecords: 2, failedGroups: 0 });
    const tree = render();
    press(buttonByLabel(tree, 'Select all'));

    await act(async () => {
      buttonByLabel(tree, 'Merge selected (2)').props.onPress();
    });

    expect(mockMergeBatch).toHaveBeenCalledTimes(1);
    expect(mockMergeBatch.mock.calls[0][0]).toEqual([
      ['a1', 'a2'],
      ['b1', 'b2'],
    ]);
  });

  it('should confirm before a large batch and only merge after the user confirms', async () => {
    // Six clusters ≥ the confirm threshold → a guard dialog, not an immediate merge.
    mockClusters = Array.from({ length: 6 }, (_, i) =>
      highCluster(`high:${i}`, `Person ${i}`, [`p${i}a`, `p${i}b`]),
    );
    mockMergeBatch.mockResolvedValue({ mergedGroups: 6, mergedRecords: 6, failedGroups: 0 });
    const tree = render();
    press(buttonByLabel(tree, 'Select all'));

    press(buttonByLabel(tree, 'Merge selected (6)'));

    // Nothing merged yet — the confirm dialog is up.
    expect(mockMergeBatch).not.toHaveBeenCalled();

    await act(async () => {
      pressableWithText(tree, 'Merge 6').props.onPress();
    });

    expect(mockMergeBatch).toHaveBeenCalledTimes(1);
    expect(mockMergeBatch.mock.calls[0][0]).toHaveLength(6);
  });

  it('should not render the toolbar when there are no clusters', () => {
    mockClusters = [];

    const tree = render();

    expect(buttonsByLabel(tree, 'Select all')).toHaveLength(0);
  });

  it('should expose accessible checkbox roles/state and toolbar button state (a11y)', () => {
    mockClusters = [highCluster('high:a', 'Ann Lee', ['a1', 'a2'])];
    const tree = render();

    const [checkbox] = clusterCheckboxes(tree);

    expect(checkbox.props.accessibilityRole).toBe('checkbox');
    expect(checkbox.props.accessibilityState).toMatchObject({ checked: false });

    press(buttonByLabel(tree, 'Select all'));

    const [checkedBox] = clusterCheckboxes(tree);
    const merge = buttonByLabel(tree, 'Merge selected (1)');

    expect(checkedBox.props.accessibilityState).toMatchObject({ checked: true });
    expect(merge.props.accessibilityState).toMatchObject({ disabled: false });
  });
});
