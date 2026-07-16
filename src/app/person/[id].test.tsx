/// <reference types="jest" />
import { AccessibilityInfo } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Button } from '@/components/Button';
import { CirclePicker } from '@/components/CirclePicker';
import type { Person } from '@/data/types';

import PersonDetail from './[id]';

// No worklets runtime under Jest — stub the tiny reanimated surface the screen
// and the wiggle hook touch. `Animated.View` is a transparent passthrough so
// the wrapped circle button still renders.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => children },
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedStyle: (factory: () => object) => factory(),
  withTiming: (toValue: number) => toValue,
  withDelay: (_delay: number, animation: number) => animation,
  withSequence: (...steps: number[]) => steps[steps.length - 1] ?? 0,
}));

// The theme + data hooks reach through the repository to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// Stub the repository entry points the screen and shared hooks call. `mock`-
// prefixed names are allowed inside the hoisted jest.mock factory.
const mockSetCircle = jest.fn((_id: string, _circle: string) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  addTouchpoint: jest.fn(),
  hideContact: jest.fn(),
  setCircle: (id: string, circle: string) => mockSetCircle(id, circle),
  setContactDetail: jest.fn(),
  setNote: jest.fn(),
  setPersonName: jest.fn(),
  setBirthday: jest.fn(),
  setMailingAddress: jest.fn(),
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
}));

// Reach-out is exercised in its own hook test; here it's inert except for the
// handlers whose wiring the screen owns (long-press → the channel options sheet).
const mockReachOut = jest.fn();
const mockReachOutStarter = jest.fn();
const mockReachOutMenu = jest.fn();
jest.mock('@/hooks/use-reach-out', () => ({
  useReachOut: () => ({
    reachOut: mockReachOut,
    reachOutCompose: jest.fn(),
    reachOutStarter: mockReachOutStarter,
    reachOutMenu: mockReachOutMenu,
    dialog: null,
  }),
}));

// The Assistant launcher has its own hook test; keep it inert here.
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: jest.fn(), dialog: null }),
}));

const mockPerson: Person = {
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
  contactNote: undefined,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

// The screen reads the person via `usePersonStatus`, which reports both the
// resolved value and whether the first lookup is still in flight. Default to a
// resolved, present person; the loading / not-found cases flip these per test.
let mockPersonValue: Person | undefined = mockPerson;
let mockPersonLoading = false;
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePersonStatus: () => ({ value: mockPersonValue, loading: mockPersonLoading }),
  useInfoRequestsForPerson: () => [],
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
        <PersonDetail />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// The circle badge under the name doubles as the picker launcher: it's the only
// button whose label announces the current circle and invites a tap to change it.
const circleBadge = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Circle: ') &&
      typeof n.props.onPress === 'function',
  )[0];

describe('PersonDetail circle picker', () => {
  beforeEach(() => {
    mockSetCircle.mockClear();
    // Keep the first-run wiggle inert so it never schedules async work in tests.
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should keep the circle picker closed until the circle badge is tapped', () => {
    const tree = render();

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(false);
    expect(picker.props.current).toBe('inner');
  });

  it('should open the circle picker when the circle badge is tapped', () => {
    const tree = render();

    act(() => {
      circleBadge(tree).props.onPress();
    });

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(true);
  });

  it('should apply the picked circle optimistically via setCircle', () => {
    const tree = render();

    act(() => {
      circleBadge(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('close');
    });

    expect(mockSetCircle).toHaveBeenCalledWith('p1', 'close');
    // The badge reflects the optimistic pick immediately, before any store
    // round-trip, and the picker closes.
    const badge = circleBadge(tree);
    const picker = tree.root.findByType(CirclePicker);

    expect(badge.props.accessibilityLabel).toBe('Circle: Close. Tap to change.');
    expect(picker.props.visible).toBe(false);
  });

  it('should be a no-op when the already-current circle is picked', () => {
    const tree = render();

    act(() => {
      circleBadge(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('inner');
    });

    expect(mockSetCircle).not.toHaveBeenCalled();
  });
});

// Any node whose direct children include a substring — used to assert what text
// the touchpoint rows render (the "Calendar" tag vs. the raw detail).
const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
  tree.root.findAll(
    (n) => n.children.some((child) => typeof child === 'string' && child.includes(needle)),
  ).length > 0;

describe('PersonDetail touchpoints', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.touchpoints = [];
  });

  it('should tag a calendar-sourced met-up as Calendar instead of its raw detail', () => {
    mockPerson.touchpoints = [
      { id: 'tc', kind: 'Met up', detail: 'met up', daysAgo: 2, whenLabel: '2d ago', source: 'calendar' },
    ];

    const tree = render();

    expect(hasText(tree, 'Calendar')).toBe(true);
    expect(hasText(tree, 'met up')).toBe(false);
  });

  it('should render a manually-logged met-up with its own detail and no Calendar tag', () => {
    mockPerson.touchpoints = [
      { id: 'tm', kind: 'Met up', detail: 'coffee downtown', daysAgo: 5, whenLabel: '5d ago', source: 'manual' },
    ];

    const tree = render();

    expect(hasText(tree, 'coffee downtown')).toBe(true);
    expect(hasText(tree, 'Calendar')).toBe(false);
  });
});

describe('PersonDetail loading vs not-found', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPersonValue = mockPerson;
    mockPersonLoading = false;
  });

  it('should NOT show "Person not found." while the lookup is still in flight', () => {
    mockPersonValue = undefined;
    mockPersonLoading = true;

    const tree = render();

    expect(hasText(tree, 'Person not found.')).toBe(false);
  });

  it('should show "Person not found." once the lookup resolves to nothing', () => {
    mockPersonValue = undefined;
    mockPersonLoading = false;

    const tree = render();

    expect(hasText(tree, 'Person not found.')).toBe(true);
  });
});

const actionButton = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAllByType(Button).find((b) => b.props.label === label);

describe('PersonDetail reach-out long-press', () => {
  beforeEach(() => {
    mockReachOut.mockClear();
    mockReachOutStarter.mockClear();
    mockReachOutMenu.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should open the reach-out options sheet when the Text action is long-pressed', () => {
    const tree = render();

    const textButton = actionButton(tree, 'Text');
    act(() => {
      textButton!.props.onLongPress();
    });

    expect(mockReachOutMenu).toHaveBeenCalledWith('text');
    expect(mockReachOut).not.toHaveBeenCalled();
  });

  it('should open the reach-out options sheet when the Email action is long-pressed', () => {
    const tree = render();

    const emailButton = actionButton(tree, 'Email');
    act(() => {
      emailButton!.props.onLongPress();
    });

    expect(mockReachOutMenu).toHaveBeenCalledWith('email');
  });

  it('should keep the standalone Conversation starter button wired to reachOutStarter', () => {
    const tree = render();

    const starter = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Pick a conversation starter for'),
    )[0];
    act(() => {
      starter.props.onPress();
    });

    expect(mockReachOutStarter).toHaveBeenCalledTimes(1);
  });
});

describe('PersonDetail rhythm sub-line', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.hasRealContact = true;
  });

  it('should read "Last connected …" when the person has a real contact anchor', () => {
    mockPerson.hasRealContact = true;

    const tree = render();

    const hasLastConnected = hasText(tree, 'Last connected');
    const hasAdded = hasText(tree, 'Added ');

    expect(hasLastConnected).toBe(true);
    expect(hasAdded).toBe(false);
  });

  it('should read "Added …" when the person has a placeholder anchor (no real contact)', () => {
    mockPerson.hasRealContact = false;

    const tree = render();

    const hasAdded = hasText(tree, 'Added ');
    const hasLastConnected = hasText(tree, 'Last connected');

    expect(hasAdded).toBe(true);
    expect(hasLastConnected).toBe(false);
  });
});
