/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, BrightDarkColors, type Palette } from '@/constants/theme';

import { CirclesDragDemo as CirclesDragDemoNative } from './CirclesDragDemo';
import {
  CIRCLES_DRAG_DEMO_BODY,
  CIRCLES_DRAG_DEMO_CAPTION,
  CIRCLES_DRAG_DEMO_TESTID,
  CirclesDragDemo as CirclesDragDemoWeb,
} from './CirclesDragDemo.web';
import type { CirclesDragDemoProps } from './types';

function makeProps(overrides: Partial<CirclesDragDemoProps> = {}): CirclesDragDemoProps {
  return {
    colors: BrightColors as Palette,
    isDark: false,
    onDismiss: jest.fn(),
    ...overrides,
  };
}

function renderWeb(props: CirclesDragDemoProps): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CirclesDragDemoWeb {...props} />);
  });
  return tree;
}

const root = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props?.['data-testid'] === CIRCLES_DRAG_DEMO_TESTID);

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label);

const textOf = (instance: ReactTestInstance): string =>
  instance.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');

describe('CirclesDragDemo (native stub)', () => {
  it('should render nothing on native — the swipe tour is the native path', () => {
    const tree = TestRenderer.create(<CirclesDragDemoNative {...makeProps()} />);

    expect(tree.toJSON()).toBeNull();
  });
});

describe('CirclesDragDemo (web)', () => {
  it('should render a single dialog overlay with the drag caption', () => {
    const tree = renderWeb(makeProps());

    const overlay = tree.root.findAll((n) => n.props?.['data-testid'] === CIRCLES_DRAG_DEMO_TESTID);
    const caption = tree.root.findAll(
      (n) => typeof n.props?.children === 'string' && n.props.children === CIRCLES_DRAG_DEMO_CAPTION,
    );

    expect(overlay).toHaveLength(1);
    expect(caption.length).toBeGreaterThan(0);
  });

  it('should expose the drag gesture caption teaching a column-to-column move', () => {
    const tree = renderWeb(makeProps());

    const text = textOf(root(tree));

    expect(text).toContain('Drag anyone to another circle');
  });

  it('should render exactly the two approved copy lines (heading + body)', () => {
    const tree = renderWeb(makeProps());

    const heading = tree.root.findAll(
      (n) => typeof n.props?.children === 'string' && n.props.children === CIRCLES_DRAG_DEMO_CAPTION,
    );
    const body = tree.root.findAll(
      (n) => typeof n.props?.children === 'string' && n.props.children === CIRCLES_DRAG_DEMO_BODY,
    );

    expect(CIRCLES_DRAG_DEMO_CAPTION).toBe('Drag anyone to another circle to re-rank them');
    expect(CIRCLES_DRAG_DEMO_BODY).toBe(
      'Grab a card and drop it in another circle — or right-click for the same move menu. Nothing is permanent.',
    );
    expect(heading).toHaveLength(1);
    expect(body).toHaveLength(1);
  });

  it('should no longer render the old glyph/arrow icons in the overlay', () => {
    const tree = renderWeb(makeProps());

    const text = textOf(root(tree));

    // The previous design rendered a "→" direction arrow glyph — it is gone now.
    expect(text).not.toContain('→');
    // No emoji/hand/cursor glyphs either.
    expect(text).not.toMatch(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}]/u);
  });

  it('should NOT render its own animated mock sample card (the real board card animates instead)', () => {
    const tree = renderWeb(makeProps());

    const text = textOf(root(tree));
    const ghost = tree.root.findAll((n) => n.props?.className === 'dbd-ghost');

    // The competing in-overlay mock card added by an earlier change is removed:
    // no gliding ghost element and no "Alex Rivera" / "Sample" card text — only
    // the instructional copy remains, so there is a single animation (the real
    // sample card on the board), not two.
    expect(ghost).toHaveLength(0);
    expect(text).not.toContain('Alex Rivera');
    expect(text).not.toContain('Sample');
  });

  it('should dismiss when the "Got it" button is pressed', () => {
    const onDismiss = jest.fn();
    const tree = renderWeb(makeProps({ onDismiss }));

    const gotIt = byAria(tree, 'Got it')[0];
    act(() => {
      gotIt.props.onClick();
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should dismiss when the Escape key is pressed', () => {
    const onDismiss = jest.fn();
    const tree = renderWeb(makeProps({ onDismiss }));

    act(() => {
      root(tree).props.onKeyDown({ key: 'Escape' });
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should NOT dismiss on a non-Escape key press', () => {
    const onDismiss = jest.fn();
    const tree = renderWeb(makeProps({ onDismiss }));

    act(() => {
      root(tree).props.onKeyDown({ key: 'Enter' });
    });

    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('should be non-blocking so the board (and its sample-card drag) stays interactive behind it', () => {
    const tree = renderWeb(makeProps());

    const overlayStyle = root(tree).props.style as { pointerEvents?: string };
    const doc = tree.root.find((n) => n.props?.role === 'document');
    const docStyle = doc.props.style as { pointerEvents?: string };

    // The full-screen wrapper ignores pointer events; only the coach-mark card
    // opts back in — so dragging the empty-board sample card behind the overlay is
    // never blocked, and there is no full-screen dismiss scrim.
    expect(overlayStyle.pointerEvents).toBe('none');
    expect(docStyle.pointerEvents).toBe('auto');
  });

  it('should no longer render a full-screen dismiss scrim', () => {
    const tree = renderWeb(makeProps());

    // The old blocking scrim (an aria-hidden, absolutely-positioned click layer)
    // is gone; dismiss is the explicit "Got it" button or Escape.
    const scrims = tree.root.findAll(
      (n) =>
        n.props?.['aria-hidden'] === 'true' &&
        typeof n.props?.onClick === 'function' &&
        n.props?.style?.position === 'absolute',
    );

    expect(scrims).toHaveLength(0);
  });

  it('should render in dark mode without throwing (themed from tokens)', () => {
    const tree = renderWeb(makeProps({ isDark: true, colors: BrightDarkColors as Palette }));

    expect(tree.toJSON()).not.toBeNull();
  });
});
