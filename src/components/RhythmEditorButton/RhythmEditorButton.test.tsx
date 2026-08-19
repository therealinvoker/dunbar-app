/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { LightColors } from '@/constants/theme';
import { REACH_OUT_NUDGE_LABEL } from '@/lib/rhythm-nudge';

import { RhythmEditorButton } from './RhythmEditorButton';
import { RhythmEditorButton as RhythmEditorButtonWeb } from './RhythmEditorButton.web';
import type { RhythmEditorButtonProps } from './types';

function makeProps(overrides: Partial<RhythmEditorButtonProps> = {}): RhythmEditorButtonProps {
  return {
    colors: LightColors,
    // The real name, not a stand-in: this control's name is invisible until you
    // hover or listen, so pinning it here means a rename that misses a file
    // fails a test instead of quietly leaving two names in the app.
    label: REACH_OUT_NUDGE_LABEL,
    onPress: jest.fn(),
    testID: 'today-rhythm-editor',
    ...overrides,
  };
}

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** The sliders glyph, found by the geometry only it renders. */
function glyph(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll((node) => node.props.viewBox !== undefined, { deep: false });
}

describe('RhythmEditorButton (native)', () => {
  it('should speak its purpose — the icon carries no text, so the name must come from the button', () => {
    const tree = render(<RhythmEditorButton {...makeProps()} />);

    const button = tree.root.find((n) => n.props.accessibilityRole === 'button');

    expect(button.props.accessibilityLabel).toBe(REACH_OUT_NUDGE_LABEL);
  });

  it('should open the editor when pressed', () => {
    const onPress = jest.fn();
    const tree = render(<RhythmEditorButton {...makeProps({ onPress })} />);

    act(() => {
      tree.root.find((n) => n.props.accessibilityRole === 'button').props.onPress();
    });

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('should show the sliders glyph', () => {
    const tree = render(<RhythmEditorButton {...makeProps()} />);

    expect(glyph(tree)).toHaveLength(1);
  });

  it('should hug the leading edge rather than stretching across the header', () => {
    const tree = render(<RhythmEditorButton {...makeProps()} />);

    const button = tree.root.find((n) => n.props.accessibilityRole === 'button');
    const style = Object.assign({}, ...[button.props.style({ pressed: false })].flat(9));

    expect(style.alignSelf).toBe('flex-start');
    expect(style.width).toBe(style.height);
  });
});

describe('RhythmEditorButton (web)', () => {
  it('should name itself for BOTH a screen reader and a hovering mouse, with one string', () => {
    const tree = render(<RhythmEditorButtonWeb {...makeProps()} />);

    const button = tree.root.find((n) => n.type === 'button');

    // The tooltip is the only wording a sighted mouse user ever gets from an
    // icon-only control, so it has to exist AND agree with the spoken name.
    expect(button.props['aria-label']).toBe(REACH_OUT_NUDGE_LABEL);
    expect(button.props.title).toBe(REACH_OUT_NUDGE_LABEL);
  });

  it('should open the editor when clicked', () => {
    const onPress = jest.fn();
    const tree = render(<RhythmEditorButtonWeb {...makeProps({ onPress })} />);

    act(() => {
      tree.root.find((n) => n.type === 'button').props.onClick();
    });

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('should not submit a surrounding form when clicked', () => {
    const tree = render(<RhythmEditorButtonWeb {...makeProps()} />);

    expect(tree.root.find((n) => n.type === 'button').props.type).toBe('button');
  });

  it('should show the same sliders glyph as native', () => {
    const tree = render(<RhythmEditorButtonWeb {...makeProps()} />);

    expect(glyph(tree)).toHaveLength(1);
  });
});
