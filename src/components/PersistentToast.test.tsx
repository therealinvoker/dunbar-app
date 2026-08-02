/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { clearPersistentToast, showPersistentToast } from '@/hooks/use-persistent-toast';

import { PersistentToast } from './PersistentToast';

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
        <PersistentToast />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** The toast body (its button node), or undefined when nothing shows. */
function body(tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined {
  return tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.endsWith('— review'),
  )[0];
}

function dismissButton(tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined {
  return tree.root.findAll((n) => n.props.accessibilityLabel === 'Dismiss')[0];
}

describe('PersistentToast', () => {
  beforeEach(() => {
    clearPersistentToast();
  });

  afterEach(() => {
    act(() => {
      clearPersistentToast();
    });
  });

  it('should render nothing until a persistent toast is raised', () => {
    const tree = render();

    expect(body(tree)).toBeUndefined();
  });

  it('should show the message and NOT auto-dismiss on a timer', () => {
    jest.useFakeTimers();
    const tree = render();

    act(() => {
      showPersistentToast('3 suggested updates', { onPress: jest.fn() });
    });

    expect(JSON.stringify(tree.toJSON())).toContain('3 suggested updates');

    // Unlike SuccessToast/UndoToast there is no clock: it stays after a long wait.
    act(() => {
      jest.advanceTimersByTime(60000);
    });

    expect(JSON.stringify(tree.toJSON())).toContain('3 suggested updates');
    jest.useRealTimers();
  });

  it('should run onPress when the body is tapped', () => {
    const onPress = jest.fn();
    const tree = render();

    act(() => {
      showPersistentToast('Address update from Jane', { onPress });
    });
    act(() => {
      body(tree)?.props.onPress();
    });

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('should run onDismiss and clear when the ✕ is tapped', () => {
    const onDismiss = jest.fn();
    const tree = render();

    act(() => {
      showPersistentToast('Address update from Jane', { onPress: jest.fn(), onDismiss });
    });
    act(() => {
      dismissButton(tree)?.props.onPress();
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(body(tree)).toBeUndefined();
  });
});
