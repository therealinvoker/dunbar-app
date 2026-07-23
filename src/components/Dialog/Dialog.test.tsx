/// <reference types="jest" />
import { View } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Dialog as DialogNative } from './Dialog';
import { Dialog as DialogWeb } from './Dialog.web';

const child = <View accessibilityLabel="dialog-child" />;

// Run the fade-in rAF synchronously so `entered` settles inside the render's
// `act(...)` (avoids a deferred setState firing after teardown).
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
  tree.root.findAll(
    (n) => n.props?.['aria-label'] === label || n.props?.accessibilityLabel === label,
  );

describe('Dialog (native stub)', () => {
  it('renders nothing on native so the existing Modal is used instead', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <DialogNative visible onClose={jest.fn()}>
          {child}
        </DialogNative>,
      );
    });

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('Dialog (web)', () => {
  it('renders nothing when not visible', () => {
    const tree = renderWeb(
      <DialogWeb visible={false} onClose={jest.fn()}>
        {child}
      </DialogWeb>,
    );

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('renders a centered dialog with its children when visible', () => {
    const tree = renderWeb(
      <DialogWeb visible onClose={jest.fn()} label="Confirm">
        {child}
      </DialogWeb>,
    );

    const dialog = byRole(tree, 'dialog');
    const rendered = byAria(tree, 'dialog-child');

    expect(dialog.length).toBe(1);
    expect(rendered.length).toBeGreaterThanOrEqual(1);
  });

  it('calls onClose when the scrim is pressed', () => {
    const onClose = jest.fn();
    const tree = renderWeb(
      <DialogWeb visible onClose={onClose}>
        {child}
      </DialogWeb>,
    );

    const scrim = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];
    act(() => {
      scrim.props.onMouseDown();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
