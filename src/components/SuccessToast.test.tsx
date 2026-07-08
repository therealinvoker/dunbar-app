/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { clearSuccessToast, showSuccessToast } from '@/hooks/use-success-toast';

import { SuccessToast } from './SuccessToast';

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
        <SuccessToast />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

describe('SuccessToast', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearSuccessToast();
  });

  afterEach(() => {
    act(() => {
      clearSuccessToast();
    });
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should render nothing until a success toast is raised', () => {
    const tree = render();

    const wrappers = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');

    expect(wrappers).toHaveLength(0);
  });

  it('should show the message once a success toast is raised', () => {
    const tree = render();

    act(() => {
      showSuccessToast('Added Jane');
    });

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Added Jane');
  });

  it('should not block touches — the pill and its wrapper pass presses through', () => {
    const tree = render();

    act(() => {
      showSuccessToast('Added Jane');
    });

    const passthrough = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');
    const inert = tree.root.findAll((n) => n.props.pointerEvents === 'none');

    expect(passthrough.length).toBeGreaterThan(0);
    expect(inert.length).toBeGreaterThan(0);
  });

  it('should auto-dismiss after the visible window elapses', () => {
    const tree = render();

    act(() => {
      showSuccessToast('Added Jane');
    });

    expect(JSON.stringify(tree.toJSON())).toContain('Added Jane');

    act(() => {
      jest.advanceTimersByTime(2500);
    });

    expect(JSON.stringify(tree.toJSON())).not.toContain('Added Jane');
    expect(tree.root.findAll((n) => n.props.pointerEvents === 'box-none')).toHaveLength(0);
  });
});
