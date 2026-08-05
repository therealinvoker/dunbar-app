/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { BrightColors, BrightDarkColors } from '@/constants/theme';
import { beginSyncStatus, endSyncStatus } from '@/hooks/use-sync-status';
import { setThemePref } from '@/hooks/use-theme';
import { withAlpha } from '@/lib/circles';

import { SyncStatusIndicator } from './SyncStatusIndicator';

// Reanimated needs its worklets runtime, absent under Jest. Stub the tiny surface
// the chip uses so the fade renders as an inert passthrough that PRESERVES props
// (`role`, `pointerEvents`, `style`). Mirrors the SuccessToast test stub.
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

// The theme hook reaches through the repository to the SQLite-backed db, which has
// no native binding under Jest. Stub it to the no-db path.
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
        <SyncStatusIndicator />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

describe('SyncStatusIndicator', () => {
  afterEach(() => {
    act(() => {
      endSyncStatus();
      // Reset the appearance store so a dark-theme test can't leak into the next.
      setThemePref('system');
    });
  });

  it('should render nothing while no sync is running', () => {
    const tree = render();

    const wrappers = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');

    expect(wrappers).toHaveLength(0);
  });

  it('should show the Syncing chip once a sync begins', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Syncing');
  });

  it('should paint a dark, translucent chip from the ink token in a light theme', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const chip = tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];
    const { backgroundColor } = StyleSheet.flatten(chip?.props.style);
    const expectedBackground = withAlpha(BrightColors.ink, 0.8);

    expect(backgroundColor).toBe(expectedBackground);
  });

  it('should keep the light-theme Syncing text legible on the dark chip', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const label = tree.root.findAll((n) => n.props.numberOfLines === 1)[0];
    const { color } = StyleSheet.flatten(label?.props.style);

    expect(color).toBe(BrightColors.bg);
  });

  // Regression guard for the on-device bug: in dark themes `c.ink` is near-WHITE,
  // so deriving the chip background from it painted a glaring, seemingly-opaque
  // white block. The chip must instead stay a DARK translucent scrim in dark mode.
  it('should keep the chip a dark translucent scrim (never near-white ink) in a dark theme', () => {
    act(() => {
      setThemePref('dark');
    });
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const chip = tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];
    const { backgroundColor } = StyleSheet.flatten(chip?.props.style);

    expect(backgroundColor).toBe(withAlpha(BrightDarkColors.surfaceAlt, 0.8));
    // The old bug: the near-white ink token at 0.8 alpha reads as a solid white pill.
    expect(backgroundColor).not.toBe(withAlpha(BrightDarkColors.ink, 0.8));
  });

  it('should keep the dark-theme Syncing text legible with the light ink token', () => {
    act(() => {
      setThemePref('dark');
    });
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const label = tree.root.findAll((n) => n.props.numberOfLines === 1)[0];
    const { color } = StyleSheet.flatten(label?.props.style);

    expect(color).toBe(BrightDarkColors.ink);
  });

  it('should not block touches — the chip and its wrapper pass presses through', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const passthrough = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');
    const inert = tree.root.findAll((n) => n.props.pointerEvents === 'none');

    expect(passthrough.length).toBeGreaterThan(0);
    expect(inert.length).toBeGreaterThan(0);
  });

  it('should hide again once the sync ends', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });

    expect(JSON.stringify(tree.toJSON())).toContain('Syncing');

    act(() => {
      endSyncStatus();
    });

    expect(tree.root.findAll((n) => n.props.pointerEvents === 'box-none')).toHaveLength(0);
  });

  it('should announce as a polite status for assistive tech', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const chip = tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];

    expect(chip?.props.role).toBe('status');
  });
});
