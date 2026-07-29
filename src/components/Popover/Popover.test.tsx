/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { View } from 'react-native';

import { Popover as PopoverNative } from './Popover';
import { Popover as PopoverWeb } from './Popover.web';

// The theme hook reaches through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (same as the picker tests).
// (babel-jest hoists this above the imports above.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The web popover portals its overlay to <body> via react-dom's `createPortal`
// (so its `position: fixed` escapes any transformed ancestor — see the drawer
// regression below). Stub the portal to render its node inline so the node-based
// test renderer can still find it, while recording the container it was handed.
const mockCreatePortal = jest.fn((node: React.ReactNode, _container: unknown) => node);
jest.mock('react-dom', () => ({
  createPortal: (node: React.ReactNode, container: unknown) => mockCreatePortal(node, container),
}));

const child = <View accessibilityLabel="popover-child" />;

function renderWeb(node: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(node);
  });
  return tree;
}

const byRole = (tree: TestRenderer.ReactTestRenderer, role: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.role === role);

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label || n.props?.accessibilityLabel === label);

describe('Popover (native stub)', () => {
  it('renders nothing on native so the existing Modal sheet is used instead', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <PopoverNative visible onClose={jest.fn()}>
          {child}
        </PopoverNative>,
      );
    });

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('Popover (web)', () => {
  it('renders nothing when not visible', () => {
    const tree = renderWeb(
      <PopoverWeb visible={false} onClose={jest.fn()}>
        {child}
      </PopoverWeb>,
    );

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('renders a dialog with its children when visible', () => {
    const tree = renderWeb(
      <PopoverWeb visible onClose={jest.fn()}>
        {child}
      </PopoverWeb>,
    );

    const dialog = byRole(tree, 'dialog');
    const rendered = byAria(tree, 'popover-child');

    expect(dialog.length).toBe(1);
    expect(rendered.length).toBeGreaterThanOrEqual(1);
  });

  it('calls onClose when the backdrop is pressed', () => {
    const onClose = jest.fn();
    const tree = renderWeb(
      <PopoverWeb visible onClose={onClose}>
        {child}
      </PopoverWeb>,
    );

    const backdrop = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];
    act(() => {
      backdrop.props.onMouseDown();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders inline (no portal) when there is no DOM, e.g. the node test renderer', () => {
    // With no `document`, the popover falls back to an inline render — the same
    // path the other web tests above exercise — so it must not touch createPortal.
    mockCreatePortal.mockClear();

    const tree = renderWeb(
      <PopoverWeb visible onClose={jest.fn()}>
        {child}
      </PopoverWeb>,
    );

    const dialog = byRole(tree, 'dialog');

    expect(dialog.length).toBe(1);
    expect(mockCreatePortal).not.toHaveBeenCalled();
  });

  // Desktop regression: the person-detail route renders inside the SidePanel
  // drawer, whose slide-in `transform` becomes the containing block for any
  // `position: fixed` descendant — which pinned this popover to the drawer box
  // and pushed it off-screen ("clicking the circle does nothing"). Portaling the
  // overlay to <body> escapes that transformed subtree so `fixed` anchors to the
  // viewport again.
  it('portals the overlay to document.body so its fixed position escapes a transformed ancestor', () => {
    const fakeBody = {};
    const fakeDoc = {
      body: fakeBody,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const originalDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = fakeDoc;
    mockCreatePortal.mockClear();

    try {
      const tree = renderWeb(
        <PopoverWeb visible onClose={jest.fn()}>
          {child}
        </PopoverWeb>,
      );

      const dialog = byRole(tree, 'dialog');
      const [, container] = mockCreatePortal.mock.calls[0] ?? [];

      expect(dialog.length).toBe(1);
      expect(mockCreatePortal).toHaveBeenCalledTimes(1);
      expect(container).toBe(fakeBody);
    } finally {
      (globalThis as { document?: unknown }).document = originalDoc;
    }
  });
});
