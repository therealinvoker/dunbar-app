/// <reference types="jest" />
import type { ReactElement } from 'react';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, type Palette } from '@/constants/theme';

import { ChevronNav as ChevronNavNative } from './ChevronNav';
import { ChevronNav as ChevronNavWeb } from './ChevronNav.web';

const colors = BrightColors as Palette;

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label);

const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props?.['data-testid'] === id)[0];

function renderWeb(element: ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

describe('ChevronNav (native stub)', () => {
  it('should render nothing on native — the swipe pager is the native path', () => {
    const tree = renderWeb(
      <ChevronNavNative direction="next" colors={colors} disabled={false} onClick={jest.fn()} />,
    );

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('ChevronNav (web)', () => {
  it('should render the prev glyph with a custom prev label', () => {
    const tree = renderWeb(
      <ChevronNavWeb
        direction="prev"
        colors={colors}
        disabled={false}
        onClick={jest.fn()}
        prevLabel="Previous card"
      />,
    );

    const button = byAria(tree, 'Previous card')[0];

    expect(button).toBeDefined();
    expect(button.props.disabled).toBe(false);
  });

  it('should render the next glyph with a custom next label', () => {
    const tree = renderWeb(
      <ChevronNavWeb
        direction="next"
        colors={colors}
        disabled={false}
        onClick={jest.fn()}
        nextLabel="Next card"
      />,
    );

    const button = byAria(tree, 'Next card')[0];

    expect(button).toBeDefined();
  });

  it('should fire onClick when the enabled chevron is pressed', () => {
    const onClick = jest.fn();
    const tree = renderWeb(
      <ChevronNavWeb
        direction="next"
        colors={colors}
        disabled={false}
        onClick={onClick}
        nextLabel="Next card"
      />,
    );

    act(() => {
      byAria(tree, 'Next card')[0].props.onClick();
    });

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('should mark the button disabled and drop pointer events at the end', () => {
    const tree = renderWeb(
      <ChevronNavWeb
        direction="prev"
        colors={colors}
        disabled
        onClick={jest.fn()}
        prevLabel="Previous card"
      />,
    );

    const button = byAria(tree, 'Previous card')[0];

    expect(button.props.disabled).toBe(true);
    expect(button.props['aria-disabled']).toBe(true);
    expect(button.props.style.pointerEvents).toBe('none');
  });

  it('should forward a testID as data-testid for query hooks', () => {
    const tree = renderWeb(
      <ChevronNavWeb
        direction="next"
        colors={colors}
        disabled={false}
        onClick={jest.fn()}
        testID="today-next"
      />,
    );

    const button = byTestID(tree, 'today-next');

    expect(button).toBeDefined();
  });

  it('should render the tall rounded-rectangle dimensions (40×60, radius 10, 30px glyph)', () => {
    const tree = renderWeb(
      <ChevronNavWeb direction="next" colors={colors} disabled={false} onClick={jest.fn()} />,
    );

    const style = byAria(tree, 'Next')[0].props.style;

    expect(style.width).toBe(40);
    expect(style.height).toBe(60);
    expect(style.borderRadius).toBe(10);
    expect(style.fontSize).toBe(30);
    expect(style.lineHeight).toBe('30px');
  });

  it('should use an inverted fill (ink background, surface glyph) so it flips with the theme', () => {
    const tree = renderWeb(
      <ChevronNavWeb direction="next" colors={colors} disabled={false} onClick={jest.fn()} />,
    );

    const style = byAria(tree, 'Next')[0].props.style;

    expect(style.background).toBe(colors.ink);
    expect(style.color).toBe(colors.surface);
  });
});
