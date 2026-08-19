/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Tips from './tips';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the screen renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Analytics is best-effort; mock it so the step-view event can be asserted
// without a real network capture.
jest.mock('@/lib/analytics', () => ({ captureEvent: jest.fn() }));
import { captureEvent } from '@/lib/analytics';
const mockedCaptureEvent = captureEvent as jest.MockedFunction<typeof captureEvent>;

// Reanimated isn't set up under Jest here; render its Animated.View as a plain
// View and stub the chainable entering builders (FadeInDown/ZoomIn).
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View } = require('react-native');
  const chainable = () => {
    const obj: Record<string, () => unknown> = {};
    const fn = () => obj;
    obj.delay = fn;
    obj.duration = fn;
    return obj;
  };
  return {
    __esModule: true,
    default: { View: (props: Record<string, unknown>) => React.createElement(View, props) },
    FadeInDown: chainable(),
    ZoomIn: chainable(),
  };
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Tips />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const primaryButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((node) => node.props.accessibilityRole === 'button');

const sourceLabels = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll((node) => node.props.accessibilityRole === 'image')
    .map((node: ReactTestInstance) => node.props.accessibilityLabel);

describe('Tips', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockedCaptureEvent.mockClear();
  });

  it('should record the tips step view on mount', () => {
    render();

    expect(mockedCaptureEvent).toHaveBeenCalledWith('onboarding_step_viewed', { step: 'tips' });
  });

  it('should title the page "Intersection" as an accessible heading', () => {
    const tree = render();

    const heading = tree.root.find((node) => node.props.accessibilityRole === 'header');

    expect(heading.props.children).toBe('Intersection');
  });

  it('should explain how Dunbar cross-references the relationship signals', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('cross-referencing');
    expect(json).toContain('email, calendar, messages');
  });

  it('should surface all four signal sources with accessible labels', () => {
    const tree = render();

    const labels = sourceLabels(tree);

    expect(labels).toEqual(expect.arrayContaining(['Email', 'Calendar', 'Messages', 'Social']));
  });

  it('should reuse the connections page service glyphs instead of emoji', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Cal');
    expect(json).toContain('Msg');
    expect(json).toContain('@');
    expect(json).not.toContain('📅');
    expect(json).not.toContain('💬');
  });

  it('should continue into the consolidated connect-sources step in first-run mode when pressed', () => {
    const tree = render();

    const button = primaryButton(tree);
    act(() => {
      button.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/onboarding/connect-sources',
      params: { entry: 'onboarding' },
    });
  });

  it('should expose the primary action as an accessible button', () => {
    const tree = render();

    const button = primaryButton(tree);

    expect(button.props.accessibilityRole).toBe('button');
  });
});

/** Force the platform for a test, casting past the readonly-ish `Platform.OS` type. */
function setPlatform(os: 'ios' | 'web') {
  (Platform as unknown as { OS: string }).OS = os;
}

/** Flatten the Screen's scroll content-container style (where the inset lives). */
function contentStyle(tree: TestRenderer.ReactTestRenderer): Record<string, unknown> {
  const scroll = tree.root.find((n) => n.props?.contentContainerStyle !== undefined);
  return StyleSheet.flatten(scroll.props.contentContainerStyle) as Record<string, unknown>;
}

describe('Tips desktop padding', () => {
  afterEach(() => {
    setPlatform('ios');
  });

  it('should NOT apply the max-width inset on native phones', () => {
    setPlatform('ios');

    const style = contentStyle(render());

    expect(style.maxWidth).toBeUndefined();
    expect(style.alignSelf).toBeUndefined();
  });

  it('should comfortably inset the content (max-width + centered + generous padding) on desktop web', () => {
    setPlatform('web');

    const style = contentStyle(render());

    expect(style.maxWidth).toBe(720);
    expect(style.alignSelf).toBe('center');
    expect(style.paddingHorizontal).toBe(40);
    expect(style.paddingTop).toBe(40);
    expect(style.paddingBottom).toBe(40);
  });
});
