/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { View } from 'react-native';

import { SidePanel as SidePanelNative } from './SidePanel';
import { SidePanel as SidePanelWeb } from './SidePanel.web';

// The theme hook reaches through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (same as the picker tests).
// (babel-jest hoists this above the imports above.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const child = <View accessibilityLabel="panel-child" />;

// Run the slide-in rAF synchronously so the `entered` state settles inside the
// render's `act(...)` (avoids a deferred setState firing after teardown).
beforeAll(() => {
  jest
    .spyOn(globalThis, 'requestAnimationFrame')
    .mockImplementation((cb: FrameRequestCallback): number => {
      cb(0);
      return 0;
    });
  jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterAll(() => {
  jest.restoreAllMocks();
});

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

describe('SidePanel (native stub)', () => {
  it('renders nothing on native so the existing route/sheet is used instead', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <SidePanelNative visible onClose={jest.fn()}>
          {child}
        </SidePanelNative>,
      );
    });

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('SidePanel (web)', () => {
  it('renders nothing when not visible', () => {
    const tree = renderWeb(
      <SidePanelWeb visible={false} onClose={jest.fn()}>
        {child}
      </SidePanelWeb>,
    );

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('renders a labelled dialog with its children when visible', () => {
    const tree = renderWeb(
      <SidePanelWeb visible onClose={jest.fn()} label="Contact">
        {child}
      </SidePanelWeb>,
    );

    const dialog = byRole(tree, 'dialog');
    const rendered = byAria(tree, 'panel-child');

    expect(dialog.length).toBe(1);
    expect(rendered.length).toBeGreaterThanOrEqual(1);
  });

  it('calls onClose when the scrim is pressed', () => {
    const onClose = jest.fn();
    const tree = renderWeb(
      <SidePanelWeb visible onClose={onClose}>
        {child}
      </SidePanelWeb>,
    );

    const scrim = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];
    act(() => {
      scrim.props.onMouseDown();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when the close button is pressed', () => {
    const onClose = jest.fn();
    const tree = renderWeb(
      <SidePanelWeb visible onClose={onClose}>
        {child}
      </SidePanelWeb>,
    );

    const closeBtn = byAria(tree, 'Close')[0];
    act(() => {
      closeBtn.props.onClick();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
