/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors } from '@/constants/theme';
import { clearSuccessToast, showErrorToast, showInfoPill, showSuccessToast } from '@/hooks/use-success-toast';

import { SuccessToast } from './SuccessToast';

// Reanimated needs its worklets runtime, absent under Jest. Stub the tiny surface
// the toast uses so the fade renders as an inert passthrough that PRESERVES props
// (`accessibilityRole`, `pointerEvents`, `style`), so the tests can read the pill's
// role and dot color. The `FadeIn`/`FadeOut` builders are chainable no-ops.
// `jest.mock` is hoisted above the imports by babel.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  const chainable: { duration: () => typeof chainable } = { duration: () => chainable };
  const View = ({
    entering: _entering,
    exiting: _exiting,
    ...props
  }: Record<string, unknown>) => React.createElement(RN.View, props);
  return {
    __esModule: true,
    default: { View },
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

/** The live pill (its polite live-region node), or undefined when nothing shows. */
function pill(tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined {
  return tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];
}

/** The resolved background color of the 9×9 leading dot inside the pill. */
function dotColor(tree: TestRenderer.ReactTestRenderer): string | undefined {
  const dot = tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props.style) as { width?: number; height?: number } | undefined;
    return !!flat && flat.width === 9 && flat.height === 9;
  })[0];
  const flat = StyleSheet.flatten(dot?.props.style) as { backgroundColor?: string } | undefined;
  return flat?.backgroundColor;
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

  it('should render the info tone as a polite status with the neutral muted dot', () => {
    // The default test theme resolves to Bright + light (see use-theme), so the
    // neutral token is `BrightColors.muted` — deliberately not sage/accent.
    const tree = render();

    act(() => {
      showInfoPill('Pan or zoom to a city to find friends on LinkedIn.');
    });
    const role = pill(tree)?.props.role;
    const color = dotColor(tree);

    expect(role).toBe('status');
    expect(color).toBe(BrightColors.muted);
  });

  it('should keep success and error assertive alerts with dots distinct from info', () => {
    const tree = render();

    act(() => {
      showSuccessToast('Saved');
    });
    const successRole = pill(tree)?.props.role;
    const successDot = dotColor(tree);

    act(() => {
      showErrorToast('Failed');
    });
    const errorRole = pill(tree)?.props.role;
    const errorDot = dotColor(tree);

    act(() => {
      showInfoPill('Heads up');
    });
    const infoDot = dotColor(tree);

    expect(successRole).toBe('alert');
    expect(errorRole).toBe('alert');
    expect(new Set([successDot, errorDot, infoDot]).size).toBe(3);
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
