/// <reference types="jest" />
import { Linking, StyleSheet } from 'react-native';
import * as SMS from 'expo-sms';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { addTouchpoint, setCircleQuiet } from '@/data/repository';
import { setThemePref } from '@/hooks/use-theme';
import type { CircleKey } from '@/constants/theme';
import type { UpcomingBirthdayContact } from '@/lib/birthdays';
import { BIRTHDAY_WISH_SUBJECT } from '@/lib/birthday-copy';
import { serializeScope } from '@/lib/circle-scope';

import { INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING, UpcomingBirthdays, type InsightsSelection } from './UpcomingBirthdays';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The move lifecycle writes the new circle through the repository + bumps the
// reactive store; assert on the writers and keep the store bump inert. Spread the
// real modules so the theme/circle-registry hooks keep their other exports.
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setCircleQuiet: jest.fn(() => Promise.resolve()),
  addTouchpoint: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
  bumpVersion: jest.fn(),
}));

// The card resolves reach details (phone/email) + the circle filter through the
// reactive data hooks; drive them from mutable fixtures so a test can inject
// contactable people and a persisted filter scope.
let mockPeople: { id: string; name: string; phone?: string; email?: string }[] = [];
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
  useSetting: (key: string) => mockSettings[key],
}));

// The Assistant launcher has its own hook test; capture startAssistant here so
// we can assert the "find birthdays" footer opens it editable (birthday
// pre-selected, NOT locked).
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

// Email sends route through the shared email-client composer; capture its calls
// and resolve to a launched ('opened') hand-off so the touchpoint logs. Its own
// first-run picker + client routing are covered by dedicated tests.
const mockComposeEmail = jest.fn((_params: { to: string; subject?: string; body?: string }) =>
  Promise.resolve({ outcome: 'opened' as const, client: 'apple' as const }),
);
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

// expo-sms is native; stub to the "available + sent" path.
jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  sendSMSAsync: jest.fn(() => Promise.resolve({ result: 'sent' })),
}));

// Reanimated / gesture-handler have no worklets or native module under Jest.
// Animated.View is a transparent passthrough; GestureDetector just renders its
// child so the row (and its Pressable) stays in the tree.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    default: {
      View: ({ children, ...props }: Record<string, unknown>) =>
        React.createElement(RN.View, props, children as React.ReactNode),
    },
  };
});
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));

// Stub the shared swipe-move gesture so the test can drive a "move committed"
// deterministically (the real worklet gesture can't fire under Jest). The real
// hook is covered by its own co-located test; here we verify the wiring: a move
// commit writes the destination circle and swaps in the Undo strip, and Undo
// reverses it. Capture the row's `onMove` so a test can invoke it.
let capturedOnMove: ((id: string, from: CircleKey, name: string, target: CircleKey) => void) | null =
  null;
jest.mock('@/hooks/use-circle-swipe-move', () => ({
  useCircleSwipeMove: (params: {
    onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
    closerKey: CircleKey | null;
    distantKey: CircleKey | null;
  }) => {
    capturedOnMove = params.onMove;
    return {
      pan: {},
      isTerminal: false,
      distantRevealKey: params.distantKey,
      closerRevealKey: params.closerKey,
      cardStyle: {},
      distantHintStyle: {},
      closerHintStyle: {},
    };
  },
}));

const mockedSetCircleQuiet = setCircleQuiet as jest.MockedFunction<typeof setCircleQuiet>;
const mockedAddTouchpoint = addTouchpoint as jest.MockedFunction<typeof addTouchpoint>;
const mockedSendSMS = SMS.sendSMSAsync as jest.MockedFunction<typeof SMS.sendSMSAsync>;

const birthday = (over: Partial<UpcomingBirthdayContact> = {}): UpcomingBirthdayContact => ({
  id: 'p1',
  name: 'Jane Doe',
  circle: 'friends',
  month: 3,
  day: 5,
  occurrenceMs: 0,
  daysUntil: 5,
  ...over,
});

/** Insets for the add-a-birthday picker, which reads them for its native modal. */
const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

let trees: TestRenderer.ReactTestRenderer[] = [];

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  trees.push(tree);
  return tree;
}

const pressableByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

const findButton = (
  tree: TestRenderer.ReactTestRenderer,
  predicate: (label: string) => boolean,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.accessibilityLabel === 'string' &&
      predicate(n.props.accessibilityLabel),
  )[0];

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

const makeSelection = (over: Partial<InsightsSelection> = {}): InsightsSelection => ({
  selectionMode: false,
  selected: new Set<string>(),
  removedIds: new Set<string>(),
  pendingDeletes: new Map(),
  onEnterSelection: jest.fn(),
  onToggleSelect: jest.fn(),
  onCancelDelete: jest.fn(),
  ...over,
});

describe('UpcomingBirthdays', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockPeople = [];
    mockSettings = {};
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    (Linking.openURL as jest.Mock).mockClear();
  });

  afterEach(() => {
    // Unmount so the move lifecycle's dissolve/spinner timers are cleared before
    // they can fire outside `act`, then restore real timers.
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    capturedOnMove = null;
    mockedSetCircleQuiet.mockClear();
    mockedAddTouchpoint.mockClear();
    mockedSendSMS.mockClear();
    mockComposeEmail.mockClear();
    mockStartAssistant.mockClear();
  });

  it('should title the card "Birthdays" (not "Birthdays coming up")', () => {
    const tree = render(<UpcomingBirthdays birthdays={[birthday()]} />);

    const text = treeText(tree);

    expect(text).toContain('Birthdays');
    expect(text).not.toContain('Birthdays coming up');
  });

  it('should render a labelled, tappable row for each upcoming birthday', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'a', name: 'Alice Adams', month: 3, day: 5, daysUntil: 5 }),
          birthday({ id: 'b', name: 'Bob Brown', month: 3, day: 20, daysUntil: 20 }),
        ]}
      />,
    );

    const rows = tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes("'s birthday"),
    );

    expect(rows).toHaveLength(2);
  });

  it('should show the date and countdown copy for each contact', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'today', name: 'Tina Today', month: 3, day: 5, daysUntil: 0 }),
          birthday({ id: 'tom', name: 'Tom Tomorrow', month: 3, day: 6, daysUntil: 1 }),
          birthday({ id: 'later', name: 'Lena Later', month: 3, day: 10, daysUntil: 5 }),
        ]}
      />,
    );

    const text = treeText(tree);

    expect(text).toContain('Today');
    expect(text).toContain('Tomorrow');
    expect(text).toContain('in 5 days');
    expect(text).toContain('Mar 5');
  });

  it('should route to a person when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        onSelectFriend={onSelectFriend}
      />,
    );

    act(() => {
      pressableByLabel(tree, "Alice Adams's birthday in 5 days, Mar 5").props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should commit a circle move on the swipe gesture, writing the destination circle and swapping in an Undo strip', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', circle: 'close', daysUntil: 5 })]}
      />,
    );

    act(() => {
      capturedOnMove?.('a', 'close', 'Alice Adams', 'friends');
    });

    const undo = findButton(tree, (l) => l.startsWith('Undo move to'));

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'friends');
    expect(undo).toBeDefined();
  });

  it('should reverse the move when Undo is tapped, writing the original circle back', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', circle: 'close', daysUntil: 5 })]}
      />,
    );

    act(() => {
      capturedOnMove?.('a', 'close', 'Alice Adams', 'friends');
    });
    mockedSetCircleQuiet.mockClear();

    act(() => {
      findButton(tree, (l) => l.startsWith('Undo move to'))!.props.onPress();
    });

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'close');
  });

  it('should enter multi-select when a row is long-pressed', () => {
    const onEnterSelection = jest.fn();
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        selection={makeSelection({ onEnterSelection })}
      />,
    );

    act(() => {
      pressableByLabel(tree, "Alice Adams's birthday in 5 days, Mar 5").props.onLongPress();
    });

    expect(onEnterSelection).toHaveBeenCalledWith('a');
  });

  it('should render rows as selectable checkboxes while multi-select is active', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        selection={makeSelection({ selectionMode: true, selected: new Set(['a']) })}
      />,
    );

    const selectedRow = tree.root.find(
      (n) =>
        n.props.accessibilityRole === 'checkbox' &&
        n.props.accessibilityLabel === 'Deselect Alice Adams',
    );

    expect(selectedRow.props.accessibilityState).toEqual({ selected: true });
  });

  it('should show a graceful empty state when nobody has an upcoming birthday', () => {
    const tree = render(<UpcomingBirthdays birthdays={[]} />);

    const text = treeText(tree);

    expect(text).toContain('No birthdays in the next month');
  });

  it('should hide birthdays whose circle is filtered out and explain why', () => {
    mockSettings[INSIGHTS_BIRTHDAY_FILTER_SCOPE_SETTING] = serializeScope({ friends: false });

    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams', circle: 'friends' })]} />,
    );

    const text = treeText(tree);

    expect(text).not.toContain("Alice Adams's birthday");
    expect(text).toContain('No birthdays in the circles');
  });

  it('should offer a Filter affordance', () => {
    const tree = render(<UpcomingBirthdays birthdays={[birthday()]} />);

    const filter = pressableByLabel(tree, 'Filter birthdays by circle');

    expect(filter).toBeDefined();
  });

  it('should open a prefilled SMS wish when a reachable contact taps Send wishes', async () => {
    mockPeople = [{ id: 'a', name: 'Alice Adams', phone: '+15551234567' }];
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    await act(async () => {
      pressableByLabel(tree, 'Send birthday wishes to Alice Adams').props.onPress();
    });

    const calls = (Linking.openURL as jest.Mock).mock.calls;
    const url = calls[calls.length - 1][0] as string;

    expect(url.startsWith('sms:')).toBe(true);
    expect(decodeURIComponent(url)).toContain('Happy birthday, Alice!');
  });

  it('should send an email wish through the chosen email app when the contact has only an email', async () => {
    mockPeople = [{ id: 'a', name: 'Alice Adams', email: 'alice@example.com' }];
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    await act(async () => {
      pressableByLabel(tree, 'Send birthday wishes to Alice Adams').props.onPress();
    });

    const emailArgs = mockComposeEmail.mock.calls[0][0];

    expect(emailArgs.to).toBe('alice@example.com');
    expect(emailArgs.subject).toBe(BIRTHDAY_WISH_SUBJECT);
    expect(emailArgs.body).toContain('Happy birthday, Alice!');
    expect(mockedAddTouchpoint).toHaveBeenCalledWith('a', 'email');
  });

  it('should not show a Send wishes action for a contact with no phone or email', () => {
    mockPeople = [{ id: 'a', name: 'Alice Adams' }];
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    const wish = findButton(tree, (l) => l.startsWith('Send birthday wishes'));

    expect(wish).toBeUndefined();
  });

  it('should cycle a native composer per reachable contact when Wish all is tapped', async () => {
    mockPeople = [
      { id: 'a', name: 'Alice Adams', phone: '+15551234567' },
      { id: 'b', name: 'Bob Brown', phone: '+15557654321' },
    ];
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'a', name: 'Alice Adams', daysUntil: 2 }),
          birthday({ id: 'b', name: 'Bob Brown', daysUntil: 4 }),
        ]}
      />,
    );

    await act(async () => {
      findButton(tree, (l) => l.startsWith('Wish all'))!.props.onPress();
    });

    expect(mockedSendSMS).toHaveBeenCalledTimes(2);
    expect(mockedAddTouchpoint).toHaveBeenCalledWith('a', 'text');
    expect(mockedAddTouchpoint).toHaveBeenCalledWith('b', 'text');
  });

  it('should text friends with a phone and fall back to email for phone-less friends on Wish all', async () => {
    mockPeople = [
      { id: 'a', name: 'Alice Adams', phone: '+15551234567' },
      { id: 'b', name: 'Bob Brown', email: 'bob@example.com' },
      { id: 'c', name: 'Carol Clark' },
    ];
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'a', name: 'Alice Adams', daysUntil: 1 }),
          birthday({ id: 'b', name: 'Bob Brown', daysUntil: 2 }),
          birthday({ id: 'c', name: 'Carol Clark', daysUntil: 3 }),
        ]}
      />,
    );

    await act(async () => {
      findButton(tree, (l) => l.startsWith('Wish all'))!.props.onPress();
    });

    const emailArgs = mockComposeEmail.mock.calls[0][0];

    expect(mockedSendSMS).toHaveBeenCalledTimes(1);
    expect(mockedAddTouchpoint).toHaveBeenCalledWith('a', 'text');
    expect(emailArgs.to).toBe('bob@example.com');
    expect(mockedAddTouchpoint).toHaveBeenCalledWith('b', 'email');
    expect(mockedAddTouchpoint).not.toHaveBeenCalledWith('c', 'text');
    expect(mockedAddTouchpoint).not.toHaveBeenCalledWith('c', 'email');
  });

  it('should size the Find-birthdays Assistant button to its content, not the full column width', () => {
    const tree = render(<UpcomingBirthdays birthdays={[birthday()]} />);

    const footer = pressableByLabel(tree, "Find your friends' birthdays with the assistant");
    const flat = StyleSheet.flatten(footer.props.style) as { alignSelf?: string };

    expect(flat.alignSelf).toBe('flex-start');
  });

  it('should open the Assistant with birthday pre-selected but editable (no lock) from the footer', () => {
    const tree = render(<UpcomingBirthdays birthdays={[birthday()]} />);

    act(() => {
      pressableByLabel(tree, "Find your friends' birthdays with the assistant").props.onPress();
    });

    expect(mockStartAssistant).toHaveBeenCalledWith({ presetFields: ['birthday'] });
  });

  // The manual counterpart to the Assistant footer: a header action that opens
  // the friend type-ahead so a birthday can be attached without first navigating
  // to that person's card. The picker's own behaviour has its own co-located test.
  it('should open the add-a-birthday picker from the header Add action', () => {
    const tree = render(
      <SafeAreaProvider initialMetrics={metrics}>
        <UpcomingBirthdays birthdays={[birthday()]} />
      </SafeAreaProvider>,
    );

    act(() => {
      pressableByLabel(tree, 'Add a birthday for a friend').props.onPress();
    });

    const searchField = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Search your friends',
    );
    expect(searchField.length).toBeGreaterThan(0);
  });

  it('should keep the add-a-birthday picker unmounted until it is opened', () => {
    const tree = render(
      <SafeAreaProvider initialMetrics={metrics}>
        <UpcomingBirthdays birthdays={[birthday()]} />
      </SafeAreaProvider>,
    );

    const searchField = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Search your friends',
    );

    expect(searchField).toEqual([]);
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` uniquely identifies a lifted
 * birthday card once the style array is flattened.
 */
const liftedSurfaceCount = (tree: TestRenderer.ReactTestRenderer): number =>
  tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props.style) as { shadowOpacity?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14;
  }).length;

describe('UpcomingBirthdays ▸ light-mode card contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift each birthday card in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    expect(liftedSurfaceCount(tree)).toBeGreaterThan(0);
  });

  it('should leave birthday cards flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
