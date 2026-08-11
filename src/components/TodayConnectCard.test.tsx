/// <reference types="jest" />
import { InteractionManager, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';
import { setThemePref } from '@/hooks/use-theme';

import { PersonCirclePicker } from './PersonCirclePicker';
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

// Shared (pooled) circles are folded into this card's circle picker; the hook has its own tests
// (usePersonSharedCircles), so stub it here to controllable links + toggle so this suite can
// assert the picker wiring without any shared-circle/db work. `mock`-prefixed names are allowed
// inside the hoisted jest.mock factory.
const mockToggleSharedCircle = jest.fn();
const mockSharedCirclesFor = jest.fn();
let mockSharedCircleLinks: {
  sharedCircleId: string;
  name: string;
  isMember: boolean;
  localCircleKey?: string;
  onThisDevice?: boolean;
}[] = [];
let mockSharedCirclesReady = true;
jest.mock('@/hooks/use-person-shared-circles', () => ({
  usePersonSharedCircles: (personId: string | undefined) => {
    mockSharedCirclesFor(personId);
    return {
      links: mockSharedCircleLinks,
      toggle: mockToggleSharedCircle,
      ready: mockSharedCirclesReady,
    };
  },
}));

// Only the circle reassignment is stubbed — the rest of the repository stays real so the theme,
// name-order and reach-out hooks keep reading through their normal (no-db) paths.
const mockSetCircle = jest.fn((_id: string, _circle: string) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setCircle: (id: string, circle: string) => mockSetCircle(id, circle),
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

// Today's circle picker offered PERSONAL circles only: the card never passed `sharedCircles`, so
// the whole "Shared circles" section was gated out and a local circle that is ALSO a shared pool
// was listed as an ordinary move destination. It now shows what the person card's picker shows.
describe('TodayConnectCard ▸ shared circles in the picker', () => {
  // A card left mounted keeps re-rendering as its first-run wiggle settles, and an OPEN picker
  // would then record a shared-circle lookup against whichever test is running by then.
  const mounted: TestRenderer.ReactTestRenderer[] = [];

  beforeEach(() => {
    mockSetCircle.mockClear();
    mockToggleSharedCircle.mockReset();
    mockSharedCirclesFor.mockReset();
    mockSharedCirclesReady = true;
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
      { sharedCircleId: 'sc-b', name: 'Soccer', isMember: false },
    ];
  });

  afterEach(() => {
    act(() => {
      for (const tree of mounted.splice(0)) tree.unmount();
    });
    mockSharedCircleLinks = [];
  });

  const renderCard = (): TestRenderer.ReactTestRenderer => {
    const tree = render(
      <TodayConnectCard person={person} onReached={jest.fn()} onSkip={jest.fn()} />,
    );
    mounted.push(tree);
    return tree;
  };

  /** Open the card's circle picker the way a user does — by tapping the circle pill. */
  const openPicker = (tree: TestRenderer.ReactTestRenderer): void => {
    const pill = tree.root.find(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Circle:') &&
        typeof n.props.onPress === 'function',
    );
    act(() => {
      pill.props.onPress();
    });
  };

  /** A picker row whose accessibility label contains `needle`, tappable or not. */
  const rowMatching = (
    tree: TestRenderer.ReactTestRenderer,
    needle: string,
  ): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.includes(needle),
    )[0];

  const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
    tree.root.findAll((n) => n.children.some((c) => typeof c === 'string' && c.includes(needle)))
      .length > 0;

  it('should show the shared circles section once the picker is open', () => {
    const tree = renderCard();

    openPicker(tree);

    const sectionShown = hasText(tree, 'Shared circles');
    const member = rowMatching(tree, 'Jane Doe is in the Book club');
    const nonMember = rowMatching(tree, 'Tap to add');

    // Both directions are present and told apart, exactly as on the person card.
    expect(sectionShown).toBe(true);
    expect(member).toBeDefined();
    expect(nonMember).toBeDefined();
  });

  // The Today pager mounts every card the user has paged through and never unmounts one, so an
  // unconditional lookup would resolve shared circles for the whole deck on every store bump.
  it('should resolve no shared circles until the picker is actually opened', () => {
    const tree = renderCard();

    const whileClosed = mockSharedCirclesFor.mock.calls.map(([id]) => id);

    openPicker(tree);

    const afterOpening = mockSharedCirclesFor.mock.calls.map(([id]) => id);

    expect(whileClosed.every((id) => id === undefined)).toBe(true);
    expect(afterOpening).toContain(person.id);
  });

  // Until the load lands for THIS person, "you're not in any shared circles yet" would be a claim
  // the card can't back up — so the section is withheld rather than guessed at.
  it('should withhold the shared section until the links have resolved', () => {
    mockSharedCirclesReady = false;
    mockSharedCircleLinks = [];

    const tree = renderCard();

    openPicker(tree);

    const claimsEmpty = hasText(tree, 'not in any shared circles yet');

    expect(claimsEmpty).toBe(false);
  });

  // The reported lag: picking a circle stalled for seconds before the picker closed, because
  // `setCircle` runs its synchronous `bumpVersion()` (a full people-deck reload) inline. The fix
  // closes the picker + reflects the pick optimistically straight away, and DEFERS the write off
  // the interaction frame so the reload can't stall the close.
  it('should close immediately, reflect the pick optimistically, and defer the circle write', () => {
    const tree = renderCard();

    openPicker(tree);

    // Capture the deferred task instead of running it, so we can prove the write is deferred.
    const deferred: (() => void)[] = [];
    const spy = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') deferred.push(task as () => void);
        return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
      });

    // Tap a PERSONAL circle row that isn't the current one (its label leads the accessibility text).
    const target = tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'button' &&
        n.props.accessibilityState?.selected === false &&
        typeof n.props.accessibilityLabel === 'string' &&
        !n.props.accessibilityLabel.includes('shared circle') &&
        typeof n.props.onPress === 'function',
    )[0];
    const chosenLabel = (target.props.accessibilityLabel as string).split(',')[0];

    act(() => {
      target.props.onPress();
    });

    // Picker closed straight away, and the write has NOT run yet — it's queued behind interactions.
    expect(tree.root.findByType(PersonCirclePicker).props.visible).toBe(false);
    expect(mockSetCircle).not.toHaveBeenCalled();

    // The circle pill already shows the picked circle (optimistic), before any store round-trip.
    const pill = tree.root.find(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Circle:'),
    );
    expect(pill.props.accessibilityLabel).toContain(chosenLabel);

    // Once interactions drain, the deferred write lands for this person.
    act(() => {
      deferred.forEach((t) => t());
    });
    expect(mockSetCircle).toHaveBeenCalledTimes(1);
    expect(mockSetCircle.mock.calls[0][0]).toBe(person.id);

    spy.mockRestore();
  });

  it('should contribute to the pool rather than reassigning the personal circle', () => {
    const tree = renderCard();

    openPicker(tree);
    act(() => {
      rowMatching(tree, 'Tap to add')!.props.onPress();
    });

    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-b', true);
    expect(mockSetCircle).not.toHaveBeenCalled();
  });

  it('should confirm before withdrawing someone from a pool', () => {
    const tree = renderCard();

    openPicker(tree);
    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });

    const confirms = hasText(tree, 'Stop sharing');

    // The write waits for the confirmation — withdrawing reaches every other member's device.
    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
    expect(confirms).toBe(true);
  });

  it('should render a pool that is not on this device as an inert explanation', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-z', name: 'Cabin crew', isMember: false, onThisDevice: false },
    ];

    const tree = renderCard();

    openPicker(tree);

    const explains = hasText(tree, 'Not on this device yet');
    const offers = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Cabin crew') &&
        typeof n.props.onPress === 'function',
    );

    expect(explains).toBe(true);
    expect(offers).toHaveLength(0);
    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
  });

  it('should name a pool with no usable name instead of rendering a blank row', () => {
    mockSharedCircleLinks = [{ sharedCircleId: 'sc-d', name: '   ', isMember: false }];

    const tree = renderCard();

    openPicker(tree);

    const row = rowMatching(tree, 'Tap to add');

    expect(row!.props.accessibilityLabel).toBe(
      "Shared shared circle. Tap to add Jane Doe to it. Their own circle won't change.",
    );
  });

  // A local circle mapped to a shared pool is ONE circle wearing two hats; listing it under both
  // "Move to" and "Shared circles" is the duplicate the person card's picker already folds away.
  it('should list a circle that is also a shared pool once, under Shared circles', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-a', name: 'Close', isMember: true, localCircleKey: 'close' },
    ];

    const tree = renderCard();

    openPicker(tree);

    const personalRows = tree.root
      .findAll(
        (n) =>
          n.props.accessibilityRole === 'button' &&
          typeof n.props.accessibilityState?.selected === 'boolean' &&
          typeof n.props.accessibilityLabel === 'string',
      )
      .map((n) => n.props.accessibilityLabel as string);
    const asMoveDestination = personalRows.filter((label) => label.startsWith('Close'));
    const asSharedPool = rowMatching(tree, 'Jane Doe is in the Close shared circle');

    expect(asMoveDestination).toHaveLength(0);
    expect(asSharedPool).toBeDefined();
  });

  it('should label every shared row for screen readers', () => {
    const tree = renderCard();

    openPicker(tree);

    const sharedRowLabels = tree.root
      .findAll(
        (n) =>
          typeof n.props.accessibilityLabel === 'string' &&
          n.props.accessibilityLabel.includes('shared circle'),
      )
      .map((n) => n.props.accessibilityLabel as string);

    expect(sharedRowLabels.length).toBeGreaterThan(0);
    expect(sharedRowLabels.every((label) => label.length > 0)).toBe(true);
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
