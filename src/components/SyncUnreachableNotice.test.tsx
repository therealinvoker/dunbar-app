/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';

import {
  __resetSyncUnreachableForTests,
  __setUnreachableStoreForTests,
  dismissSyncUnreachable,
  noteSyncUnreachable,
} from '@/hooks/use-sync-unreachable';

import { SyncUnreachableNotice } from './SyncUnreachableNotice';

// The notice throttle now persists a 15-day "last shown" clock to a durable KV store; back it with a
// map so each test starts from a clean install rather than inheriting the previous test's clock.
function makeAsyncStore() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => Promise.resolve(map.get(key) ?? null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key: string) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

// The theme hook reaches through the repository to the SQLite-backed db, which has no native binding
// under Jest. Stub it to the no-db path (same as the other root-mounted component tests).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <SyncUnreachableNotice />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** Every rendered string under a node — how a button's visible label is read back. */
function textOf(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join('');
}

/** The tappable controls in the notice (composite `Pressable`s, not their inner host views). */
function controls(tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] {
  return tree.root.findAll(
    (n) =>
      typeof n.type !== 'string' &&
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function',
  );
}

/** A control by its visible label or its explicit accessible name. */
function control(tree: TestRenderer.ReactTestRenderer, name: string): ReactTestInstance | undefined {
  return controls(tree).find((n) => n.props.accessibilityLabel === name || textOf(n).includes(name));
}

describe('SyncUnreachableNotice', () => {
  beforeEach(() => {
    mockPush.mockClear();
    __setUnreachableStoreForTests(makeAsyncStore());
    __resetSyncUnreachableForTests();
  });

  afterEach(() => {
    act(() => {
      __resetSyncUnreachableForTests();
    });
  });

  it('should render nothing while every sync is reaching the Mac', () => {
    const tree = render();

    const wrappers = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');

    expect(wrappers).toHaveLength(0);
  });

  it('should tell the user HOW to recover, not just that the sync failed', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    const text = textOf(tree.root);

    expect(text).toContain('Couldn’t reach your Mac');
    expect(text).toContain('at a new address');
    expect(text).toContain('scan a fresh code from your Mac');
  });

  it('should re-run the sync when the user taps Try again', () => {
    const tree = render();
    const retry = jest.fn();

    act(() => {
      noteSyncUnreachable(retry, 1_000);
    });
    act(() => {
      control(tree, 'Try again')?.props.onPress();
    });

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('should re-arm itself after a retry, so a retry that fails again is not swallowed by the 15-day cap', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    act(() => {
      control(tree, 'Try again')?.props.onPress();
    });

    // The card goes away while the retry runs…
    expect(controls(tree)).toHaveLength(0);

    // …and a pass that fails again moments later (well inside the 15-day window) still reports,
    // because "Try again" armed a one-shot bypass of the passive cap.
    act(() => {
      noteSyncUnreachable(jest.fn(), 2_000);
    });

    expect(textOf(tree.root)).toContain('Couldn’t reach your Mac');
  });

  it('should route to the EXISTING pairing flow when the user taps Pair again', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    act(() => {
      control(tree, 'Pair again')?.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/sync-devices');
    expect(controls(tree)).toHaveLength(0);
  });

  it('should let the user dismiss it', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    act(() => {
      control(tree, 'Dismiss')?.props.onPress();
    });

    expect(controls(tree)).toHaveLength(0);
    expect(textOf(tree.root)).toBe('');
  });

  it('should stay non-blocking and announce politely rather than as an alert', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    const passthrough = tree.root.findAll((n) => n.props.pointerEvents === 'box-none');
    const live = tree.root.findAll((n) => n.props.accessibilityLiveRegion === 'polite')[0];

    expect(passthrough.length).toBeGreaterThan(0);
    expect(live?.props.role).toBe('status');
  });

  it('should expose every new control to assistive tech as a named button', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    const names = controls(tree).map((n) => n.props.accessibilityLabel ?? textOf(n));

    expect(names).toEqual(expect.arrayContaining(['Dismiss', 'Try again', 'Pair again']));
    expect(controls(tree).every((n) => n.props.accessibilityRole === 'button')).toBe(true);
  });

  it('should stay down once dismissed until something raises it again', () => {
    const tree = render();

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    act(() => {
      dismissSyncUnreachable();
    });
    // Still inside the 15-day cap, so the next failing pass stays quiet — dismissing must not become
    // an invitation to nag.
    act(() => {
      noteSyncUnreachable(jest.fn(), 2_000);
    });

    expect(textOf(tree.root)).toBe('');
  });
});
