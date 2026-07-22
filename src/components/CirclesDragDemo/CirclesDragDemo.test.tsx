/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, BrightDarkColors, type Palette } from '@/constants/theme';

import { CirclesDragDemo as CirclesDragDemoNative } from './CirclesDragDemo';
import {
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

  it('should dismiss when the scrim is clicked (single click frees the board)', () => {
    const onDismiss = jest.fn();
    const tree = renderWeb(makeProps({ onDismiss }));

    // The scrim is the aria-hidden layer with an onClick that fills the overlay.
    const scrim = tree.root.find(
      (n) =>
        n.props?.['aria-hidden'] === 'true' &&
        typeof n.props?.onClick === 'function' &&
        n.props?.style?.position === 'absolute',
    );
    act(() => {
      scrim.props.onClick();
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should render in dark mode without throwing (themed from tokens)', () => {
    const tree = renderWeb(makeProps({ isDark: true, colors: BrightDarkColors as Palette }));

    expect(tree.toJSON()).not.toBeNull();
  });
});
