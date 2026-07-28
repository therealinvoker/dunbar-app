/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CONTACT_DELETE_HOLD_MS } from '@/hooks/use-contact-selection';
import { clearUndoToast, showUndoToast } from '@/hooks/use-undo-toast';

import { UndoToast } from './UndoToast';

// Reanimated needs its worklets runtime, absent under Jest. Stub the tiny surface
// the toast uses so the fade renders as an inert passthrough — `Animated.View`
// just renders its children and the `FadeIn`/`FadeOut` builders are chainable
// no-ops. `jest.mock` is hoisted above the imports by babel.
jest.mock('react-native-reanimated', () => {
  const chainable: { duration: () => typeof chainable } = { duration: () => chainable };
  return {
    __esModule: true,
    default: { View: ({ children }: { children?: React.ReactNode }) => children },
    FadeIn: chainable,
    FadeOut: chainable,
  };
});

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <UndoToast />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const undoButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Undo — ') &&
      typeof n.props.onPress === 'function',
  )[0];

describe('UndoToast', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearUndoToast();
  });

  afterEach(() => {
    act(() => {
      clearUndoToast();
    });
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should render nothing until an undo is offered', () => {
    const tree = render();

    const wrappers = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');

    expect(wrappers).toHaveLength(0);
  });

  it('should show the message once an undo is offered', () => {
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Removed Jane Doe');
  });

  it('should run the reversal when Undo is pressed', () => {
    const undo = jest.fn();
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', undo);
    });
    act(() => {
      undoButton(tree)?.props.onPress();
    });

    const calls = undo.mock.calls;

    expect(calls).toHaveLength(1);
  });

  it('should dismiss itself once Undo is taken, so it cannot fire twice', () => {
    const undo = jest.fn();
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', undo);
    });
    act(() => {
      undoButton(tree)?.props.onPress();
    });

    const remaining = undoButton(tree);

    expect(remaining).toBeUndefined();
  });

  it('should stay tappable, unlike the passthrough success toast', () => {
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const inert = tree.root.findAll((n) => n.props.pointerEvents === 'none');

    expect(inert).toHaveLength(0);
    expect(undoButton(tree)).toBeDefined();
  });

  it('should hold for the same window as the inline list-delete strip', () => {
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const beforeExpiry = JSON.stringify(tree.toJSON());

    expect(beforeExpiry).toContain('Removed Jane Doe');

    act(() => {
      jest.advanceTimersByTime(CONTACT_DELETE_HOLD_MS);
    });

    const afterExpiry = JSON.stringify(tree.toJSON());

    expect(afterExpiry).not.toContain('Removed Jane Doe');
  });

  it('should name the action it reverses for assistive tech', () => {
    const tree = render();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const label = undoButton(tree)?.props.accessibilityLabel;

    expect(label).toBe('Undo — Removed Jane Doe');
  });
});
