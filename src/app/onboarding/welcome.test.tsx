/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Welcome from './welcome';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the intro renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Analytics is best-effort; mock it so the funnel-start events can be asserted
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

// The rings diagram pulls in react-native-svg; render nothing so the test stays
// focused on the intro copy + the primary action, but capture the props so we
// can assert the ring labels passed to it.
const mockDiagram = { props: null as Record<string, any> | null };
jest.mock('@/components/CirclesDiagram', () => ({
  CirclesDiagram: (props: Record<string, any>) => {
    mockDiagram.props = props;
    return null;
  },
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Welcome />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const primaryButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((node) => node.props.accessibilityRole === 'button');

const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((node) => node.props.children === text).length > 0;

describe('Welcome', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockedCaptureEvent.mockClear();
    mockDiagram.props = null;
  });

  it('should mark the activation funnel start and the first step view on mount', () => {
    render();

    const events = mockedCaptureEvent.mock.calls.map((call) => call[0]);

    expect(events).toContain('onboarding_started');
    expect(mockedCaptureEvent).toHaveBeenCalledWith('onboarding_step_viewed', { step: 'welcome' });
  });

  it('should label the five circles from outer to inner, ending at the center You', () => {
    render();

    const ringLabels = (mockDiagram.props?.rings ?? []).map((ring: { label: string }) => ring.label);
    const labels = [...ringLabels, mockDiagram.props?.centerLabel];

    expect(labels).toEqual(['Acquaintances', 'Friends', 'Close', 'Inner', 'You']);
  });

  it('should render the very first intro headline', () => {
    const tree = render();

    const headline = hasText(tree, 'Keep the people who matter, close.');

    expect(headline).toBe(true);
  });

  it('should advance a first-run visitor into the tips step', () => {
    const tree = render();

    const button = primaryButton(tree);
    act(() => {
      button.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/onboarding/tips');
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

describe('Welcome desktop padding', () => {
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

// The "● Dunbar" wordmark is redundant on the Electron desktop (web build), whose left-nav chrome
// already anchors the brand. It's hidden on web and kept on native — see welcome.tsx's Platform gate.
describe('Welcome brand wordmark', () => {
  afterEach(() => {
    setPlatform('ios');
  });

  it('should keep the "● Dunbar" wordmark on native phones', () => {
    setPlatform('ios');

    const wordmark = hasText(render(), '● Dunbar');

    expect(wordmark).toBe(true);
  });

  it('should hide the redundant "● Dunbar" wordmark on desktop web (left-nav chrome owns the brand)', () => {
    setPlatform('web');

    const wordmark = hasText(render(), '● Dunbar');

    expect(wordmark).toBe(false);
  });
});
