/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CircleRhythmList } from './CircleRhythmList';

// The circle registry and theme tokens reach through to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path so the
// built-in circles resolve. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Cadence is NOT this component's state — it reads the circle registry through
// the shared hook and writes straight back through the repository, which is what
// lets Settings and the Today dialog stay in step. Drive the read and capture the
// write so both halves of that contract can be asserted.
let mockCadenceDays: Record<string, number> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCadenceDays: () => mockCadenceDays,
}));

const mockSetCadenceDaysForCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  setCadenceDaysForCircle: (...args: unknown[]) => mockSetCadenceDaysForCircle(...args),
}));

function render(ui: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(ui);
  });
  return tree;
}

// `deep: false` stops at the outermost match, so a Pressable and the host View it
// renders (which inherits the same accessibility props) count once, not twice.
const buttons = (
  tree: TestRenderer.ReactTestRenderer,
  test: (n: ReactTestInstance) => boolean = () => true,
): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityRole === 'button' && test(n), { deep: false });

const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined => buttons(tree, (n) => n.props.accessibilityLabel === label)[0];

const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((n) => n.props.children === text).length > 0;

describe('CircleRhythmList', () => {
  beforeEach(() => {
    mockSetCadenceDaysForCircle.mockClear();
    mockCadenceDays = {};
  });

  it('should render a row per built-in circle, named for the circle', () => {
    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    const inner = hasText(tree, 'Inner');
    const network = hasText(tree, 'Network');

    expect(inner).toBe(true);
    expect(network).toBe(true);
  });

  it('should show each circle current interval alongside its plain-language gloss', () => {
    mockCadenceDays = { inner: 7 };

    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    const summary = hasText(tree, '7d · weekly');

    expect(summary).toBe(true);
  });

  it('should read Never for a circle with no rhythm set', () => {
    mockCadenceDays = { inner: 0 };

    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    const never = hasText(tree, 'Never');

    expect(never).toBe(true);
  });

  it('should write a chosen preset straight back to the shared registry', () => {
    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    act(() => {
      buttonByLabel(tree, 'Inner: every 30 days')!.props.onPress();
    });

    expect(mockSetCadenceDaysForCircle).toHaveBeenCalledWith('inner', 30);
  });

  it('should delegate the Custom chip to the host rather than writing anything itself', () => {
    const onRequestCustom = jest.fn();
    const tree = render(<CircleRhythmList onRequestCustom={onRequestCustom} />);

    act(() => {
      buttonByLabel(tree, 'Inner: custom number of days')!.props.onPress();
    });

    expect(onRequestCustom).toHaveBeenCalledWith('inner');
    expect(mockSetCadenceDaysForCircle).not.toHaveBeenCalled();
  });

  it('should move the selected chip when the shared registry value changes', () => {
    mockCadenceDays = { inner: 7 };
    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);
    const before = buttonByLabel(tree, 'Inner: every 7 days')?.props.accessibilityState.selected;

    mockCadenceDays = { inner: 30 };
    act(() => {
      tree.update(<CircleRhythmList onRequestCustom={jest.fn()} />);
    });

    const after = buttonByLabel(tree, 'Inner: every 30 days')?.props.accessibilityState.selected;
    const stale = buttonByLabel(tree, 'Inner: every 7 days')?.props.accessibilityState.selected;

    expect(before).toBe(true);
    expect(after).toBe(true);
    expect(stale).toBe(false);
  });

  it('should light the Custom chip for an interval that is off the preset ladder', () => {
    mockCadenceDays = { inner: 21 };

    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    const custom = buttonByLabel(tree, 'Inner: custom number of days');

    expect(custom?.props.accessibilityState.selected).toBe(true);
  });

  // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so the
  // accessibility contract is asserted structurally — every chip is a button whose
  // accessible name says which circle and which interval it sets (the bare "30"
  // glyph alone would be meaningless out of context) and reports whether it is the
  // selected one.
  it('should name every chip for its circle and interval, and report its selection', () => {
    mockCadenceDays = { inner: 14 };

    const tree = render(<CircleRhythmList onRequestCustom={jest.fn()} />);

    const unnamed = buttons(tree, (n) => !n.props.accessibilityLabel);
    const stateless = buttons(tree, (n) => n.props.accessibilityState?.selected === undefined);
    const selected = buttonByLabel(tree, 'Inner: every 14 days');

    expect(unnamed).toHaveLength(0);
    expect(stateless).toHaveLength(0);
    expect(selected?.props.accessibilityState).toEqual({ selected: true });
  });
});
