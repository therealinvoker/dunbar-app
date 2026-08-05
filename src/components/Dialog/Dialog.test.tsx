/// <reference types="jest" />
import { View } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import {
  POPOVER_BACKDROP_Z_INDEX,
  POPOVER_CARD_Z_INDEX,
} from '@/components/Popover/Popover.web';

import { Dialog as DialogNative } from './Dialog';
import { Dialog as DialogWeb, DIALOG_Z_INDEX } from './Dialog.web';

// The web dialog portals its scrim to <body> via react-dom's `createPortal` (so
// its `position: fixed` escapes any transformed ancestor — e.g. the SidePanel
// drawer's slide-in `transform`). Stub the portal to render its node inline so
// the node-based test renderer can still find it, while recording the container
// it was handed.
const mockCreatePortal = jest.fn((node: React.ReactNode, _container: unknown) => node);
jest.mock('react-dom', () => ({
  createPortal: (node: React.ReactNode, container: unknown) => mockCreatePortal(node, container),
}));

// Dialog.web reads theme tokens via `use-theme`, which imports the SQLite-backed
// db (no native binding under Jest). Stub it to the no-db path so the module
// graph loads (mirrors the sibling screen/component tests).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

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

// A Popover paints a TRANSPARENT full-viewport backdrop that dismisses it on any outside mousedown.
// So this is not decoration: whichever of the two is higher wins the hit-test across the ENTIRE
// screen, and a dialog underneath one is visible but unclickable. That is exactly what happened to
// the circle picker's "Stop sharing?" confirmation — clicking its confirm button dismissed the
// picker instead of confirming, because the popover's backdrop got the click.
describe('Dialog (web) layering over an open Popover', () => {
  it('should out-rank a popover backdrop so a dialog over one receives its own clicks', () => {
    expect(DIALOG_Z_INDEX).toBeGreaterThan(POPOVER_BACKDROP_Z_INDEX);
    expect(DIALOG_Z_INDEX).toBeGreaterThan(POPOVER_CARD_Z_INDEX);
  });

  it('should render the scrim at that rank', () => {
    const tree = renderWeb(
      <DialogWeb visible onClose={jest.fn()}>
        {child}
      </DialogWeb>,
    );

    const scrim = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];

    expect(scrim.props.style.zIndex).toBe(DIALOG_Z_INDEX);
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

  it('gives the scrim a fixed, full-viewport overlay so it dims the whole screen', () => {
    const tree = renderWeb(
      <DialogWeb visible onClose={jest.fn()}>
        {child}
      </DialogWeb>,
    );

    const scrim = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];
    const { position, inset } = scrim.props.style;

    expect(position).toBe('fixed');
    expect(inset).toBe(0);
  });

  it('portals the scrim to document.body so its fixed position escapes a transformed ancestor', () => {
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
      renderWeb(
        <DialogWeb visible onClose={jest.fn()}>
          {child}
        </DialogWeb>,
      );

      const container = mockCreatePortal.mock.calls[0]?.[1];

      expect(container).toBe(fakeBody);
    } finally {
      (globalThis as { document?: unknown }).document = originalDoc;
    }
  });
});
