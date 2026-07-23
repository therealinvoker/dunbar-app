/// <reference types="jest" />
import { Modal, Platform } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CirclePicker } from './CirclePicker';

// The theme + circle-registry hooks reach through the repository to the
// SQLite-backed db, which has no native binding under Jest. Stub it to the
// no-db path so the registry falls back to the module-provided defaults.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

// Force the live registry to include the intake ("New Friends") circle so
// the test proves the picker actively DROPS it — not that it merely happens to
// be absent under the no-db fallback.
jest.mock('@/data/circles', () => {
  const { BUILTIN_CIRCLES, INTAKE_CIRCLE } = jest.requireActual('@/lib/circles');
  return {
    getCirclesSync: () => [...BUILTIN_CIRCLES, INTAKE_CIRCLE],
  };
});

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

// Circle rows are the buttons carrying an `accessibilityState.selected` boolean.
const rows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      typeof n.props.accessibilityState?.selected === 'boolean',
  );

describe('CirclePicker', () => {
  it('should never offer the intake "New Friends" circle as a move destination', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const labels = rows(tree).map((r) => r.props.accessibilityLabel as string);

    expect(labels.some((label) => label.includes('New Friends'))).toBe(false);
  });

  it('should still offer the real ring circles as destinations', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const labels = rows(tree).map((r) => r.props.accessibilityLabel as string);

    expect(labels.some((label) => label.startsWith('Inner'))).toBe(true);
    expect(labels.some((label) => label.startsWith('Network'))).toBe(true);
  });

  // Native regression: the web-only Popover branch must NOT replace the native
  // bottom-sheet. On native (`Platform.OS !== 'web'`) the picker still renders a
  // React Native `<Modal>` and never the web Popover's `role="dialog"` card.
  it('keeps the native Modal sheet on native (no web Popover)', () => {
    expect(Platform.OS).not.toBe('web');

    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const modals = tree.root.findAllByType(Modal);
    const webDialogs = tree.root.findAll((n) => n.props?.role === 'dialog');

    expect(modals.length).toBeGreaterThanOrEqual(1);
    expect(webDialogs.length).toBe(0);
  });
});
