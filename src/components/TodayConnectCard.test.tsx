/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';
import { setThemePref } from '@/hooks/use-theme';

import { TODAY_CARD_HEIGHT, TodayConnectCard } from './TodayConnectCard';

// Reanimated needs its worklets runtime, absent under Jest (its own /mock still
// boots the native init). Stub the tiny surface the card uses so the fade
// renders as inert, static values — `Animated.View` is a transparent passthrough.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => children },
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedStyle: (factory: () => object) => factory(),
  withTiming: (toValue: number) => toValue,
  withDelay: (_delay: number, animation: number) => animation,
  withSequence: (...steps: number[]) => steps[steps.length - 1] ?? 0,
}));

// The theme + reach-out hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// card renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Navigation isn't exercised here; provide inert router handles.
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

const person: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: undefined,
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  intervalDays: 30,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

// Synchronous safe-area metrics so any inset-reading descendant can render.
const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>);
  });
  return tree;
}

describe('TodayConnectCard', () => {
  it('should show the reach-out actions when not celebrating', () => {
    const tree = render(
      <TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Text');
    expect(json).toContain('Call');
    expect(json).toContain('Email');
    expect(json).toContain('Skip');
    expect(json).not.toContain('Reached out');
  });

  it('should wear a "Birthday today" badge when birthdayToday is set, keeping the reach-out actions', () => {
    const tree = render(
      <TodayConnectCard person={person} birthdayToday onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Birthday today');
    expect(json).toContain('Text');
    expect(json).toContain('Call');
    expect(json).toContain('Email');
  });

  it('should expose the birthday badge to screen readers with a plain-language label', () => {
    const tree = render(
      <TodayConnectCard person={person} birthdayToday onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const labelled = tree.root.findAll(
      (node) => node.props.accessibilityLabel === 'Birthday today',
    );

    expect(labelled.length).toBeGreaterThan(0);
  });

  it('should float the badge in the top-right corner so it does not grow the card', () => {
    const tree = render(
      <TodayConnectCard person={person} birthdayToday onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const badge = tree.root.find((node) => node.props.accessibilityLabel === 'Birthday today');
    const flatStyle = Object.assign({}, ...[badge.props.style].flat(Infinity).filter(Boolean));

    // Absolutely positioned + pinned top-right ⇒ out of flow, so the birthday
    // card matches a normal card's height.
    expect(flatStyle.position).toBe('absolute');
    expect(flatStyle.top).toBeDefined();
    expect(flatStyle.right).toBeDefined();
  });

  it('should not render the old inline birthday subtext row (avoids growing the card)', () => {
    const tree = render(
      <TodayConnectCard person={person} birthdayToday onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).not.toContain('send a little love');
  });

  it('should not show the birthday badge by default', () => {
    const tree = render(
      <TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).not.toContain('Birthday today');
  });

  it('should swap the actions for a "Reached out ✓" confirmation when celebrating', () => {
    const tree = render(
      <TodayConnectCard person={person} celebrating onReached={jest.fn()} onSkip={jest.fn()} />,
    );

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Reached out ✓');
    expect(json).not.toContain('Skip');
  });
});

/**
 * The flattened style of the fixed-height card surface — the one node whose
 * style declares the uniform `TODAY_CARD_HEIGHT`. Returns `undefined` when no
 * such node exists so a missing height fails loudly.
 */
const cardStyle = (
  tree: TestRenderer.ReactTestRenderer,
): { height?: number; overflow?: string } | undefined => {
  const node = tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props.style) as { height?: number } | undefined;
    return !!flat && flat.height === TODAY_CARD_HEIGHT;
  })[0];
  return node
    ? (StyleSheet.flatten(node.props.style) as { height?: number; overflow?: string })
    : undefined;
};

describe('TodayConnectCard ▸ fixed height', () => {
  it('should give the card a fixed height that clips overflowing content', () => {
    const tree = render(<TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />);

    const style = cardStyle(tree);

    expect(style?.height).toBe(TODAY_CARD_HEIGHT);
    expect(style?.overflow).toBe('hidden');
  });

  it('should keep the SAME fixed height regardless of how much content a card has', () => {
    // A sparse card (no phone, no email) and a full card (phone + email) must
    // resolve to the same height so the deck never grows/shrinks between people.
    const sparse: Person = { ...person, phone: undefined, email: undefined };
    const full: Person = { ...person, phone: '5551234567', email: 'jane@example.com' };

    const sparseHeight = cardStyle(
      render(<TodayConnectCard person={sparse} onReached={jest.fn()} onSkip={jest.fn()} />),
    )?.height;
    const fullHeight = cardStyle(
      render(<TodayConnectCard person={full} onReached={jest.fn()} onSkip={jest.fn()} />),
    )?.height;

    expect(sparseHeight).toBe(TODAY_CARD_HEIGHT);
    expect(fullHeight).toBe(TODAY_CARD_HEIGHT);
  });

  it('should cap the name and rhythm note at two lines so long text cannot grow the card', () => {
    const tree = render(<TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />);

    const capped = tree.root.findAll((n) => n.props.numberOfLines === 2);

    // Both the name and the note are line-clamped (the card also clips overflow).
    expect(capped.length).toBeGreaterThanOrEqual(2);
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` + `elevation: 4` uniquely
 * identify the lifted connect card once the style array is flattened.
 */
const liftedSurfaceCount = (tree: TestRenderer.ReactTestRenderer): number =>
  tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;

describe('TodayConnectCard ▸ light-mode card contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift the connect card in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render(<TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />);

    expect(liftedSurfaceCount(tree)).toBeGreaterThan(0);
  });

  it('should leave the connect card flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render(<TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />);

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
