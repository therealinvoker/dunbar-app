/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DarkColors, LightColors, type Palette } from '@/constants/theme';

import {
  GLOBAL_SCROLLBAR_STYLE_ID,
  GlobalScrollbarStyle,
  globalScrollbarCss,
} from './GlobalScrollbarStyle';

// Drive the active palette so the test can prove the injected style follows the
// theme (light vs dark) rather than a static color.
const mockColors: { value: Palette } = { value: DarkColors };
jest.mock('@/hooks/use-theme', () => ({
  useColors: () => mockColors.value,
}));

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<GlobalScrollbarStyle />);
  });
  return tree;
}

const styleNodes = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((n) => n.type === 'style', { deep: true });

beforeEach(() => {
  mockColors.value = DarkColors;
});

describe('globalScrollbarCss', () => {
  it('should be token-driven so the thumb color follows the active light/dark palette', () => {
    const darkCss = globalScrollbarCss(DarkColors);
    const lightCss = globalScrollbarCss(LightColors);

    expect(darkCss).toContain('scrollbar-width: thin');
    expect(darkCss).toContain('::-webkit-scrollbar-thumb');
    expect(darkCss).toContain(`scrollbar-color: ${DarkColors.borderStrong} transparent`);
    expect(lightCss).toContain(`scrollbar-color: ${LightColors.borderStrong} transparent`);
    // The two themes invert at runtime, so the CSS must differ between them — a
    // single static color (the dead `global.css` approach) would fail this.
    expect(darkCss).not.toBe(lightCss);
  });
});

describe('GlobalScrollbarStyle', () => {
  it('should inject a global <style> carrying the active palette on web', () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    mockColors.value = DarkColors;
    const tree = render();

    const styles = styleNodes(tree);
    const injected = styles.find((n) => n.props.id === GLOBAL_SCROLLBAR_STYLE_ID);
    const css = injected?.props.children as string;

    expect(injected).toBeDefined();
    expect(css).toContain(`scrollbar-color: ${DarkColors.borderStrong} transparent`);

    Platform.OS = originalOS;
  });

  it('should re-inject with the light palette when the theme flips', () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    mockColors.value = LightColors;
    const tree = render();

    const injected = styleNodes(tree).find((n) => n.props.id === GLOBAL_SCROLLBAR_STYLE_ID);
    const css = injected?.props.children as string;

    expect(css).toContain(`scrollbar-color: ${LightColors.borderStrong} transparent`);

    Platform.OS = originalOS;
  });

  it('should be a no-op on native (the OS draws the scrollbar)', () => {
    // Platform.OS defaults to a native platform under jest-expo.
    const tree = render();

    expect(styleNodes(tree)).toHaveLength(0);
  });
});
