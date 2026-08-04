/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { beginSyncStatus, endSyncStatus } from '@/hooks/use-sync-status';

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

  it('should announce as a polite status for assistive tech', () => {
    const tree = render();

    act(() => {
      beginSyncStatus();
    });
    const chip = tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];

    expect(chip?.props.role).toBe('status');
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
});
