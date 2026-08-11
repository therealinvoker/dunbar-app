/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import { openText } from '@/lib/text-client';
import { isWhatsappAutoSendAvailable, sendWhatsappAuto } from '@/lib/whatsapp-send';

import TodayStream from './TodayStream';

const mockSendDesktopMessage = sendDesktopMessage as jest.Mock;
const mockOpenDesktopTextComposer = openDesktopTextComposer as jest.Mock;
const mockOpenText = openText as jest.Mock;
const mockIsWhatsappAutoSendAvailable = isWhatsappAutoSendAvailable as jest.Mock;
const mockSendWhatsappAuto = sendWhatsappAuto as jest.Mock;

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The real connect card pulls in the whole reach-out / contacts stack; the
// stream test only asserts WHICH person a card renders (and its birthday flag),
// so swap in a light stub that exposes the person via a testID.
jest.mock('@/components/TodayConnectCard', () => {
  const React = require('react');
  const RN = require('react-native');
  const TodayConnectCard = ({
    person,
    birthdayToday,
  }: {
    person: { id: string; name: string };
    birthdayToday?: boolean;
  }) =>
    React.createElement(RN.View, {
      testID: `connect-card-${person.id}`,
      accessibilityLabel: person.name,
      accessibilityState: birthdayToday ? { selected: true } : undefined,
    });
  TodayConnectCard.displayName = 'TodayConnectCard';
  return { TodayConnectCard };
});

const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

const mockAddTouchpoint = jest.fn();
jest.mock('@/data/repository', () => ({
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
  addTouchpoint: (...args: unknown[]) => mockAddTouchpoint(...args),
}));

// The inline quick-reply's send primitives. Mocked so no OS hand-off / desktop bridge is ever touched;
// each test sets the return it exercises. `text-client` keeps its real pure resolvers (channel
// resolution, digits) and only stubs the WhatsApp prefill opener.
jest.mock('@/lib/desktop-text', () => ({
  sendDesktopMessage: jest.fn(async () => ({ ok: true })),
  openDesktopTextComposer: jest.fn(async () => true),
}));
jest.mock('@/lib/whatsapp-send', () => ({
  isWhatsappAutoSendAvailable: jest.fn(() => false),
  sendWhatsappAuto: jest.fn(async () => ({ ok: false, status: 'unsupported' })),
}));
jest.mock('@/lib/text-client', () => {
  const actual = jest.requireActual('@/lib/text-client');
  return { ...actual, openText: jest.fn(async () => true) };
});

let mockNudges: Person[] = [];
let mockPeople: Person[] = [];
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useTodayData: () => ({ nudges: mockNudges }),
  usePeople: () => mockPeople,
  useSetting: (key: string) => mockSettings[key],
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Desktop message bridge: OFF by default (phone / plain-browser degradation).
// A test flips these to exercise the lazy snippet hydration path.
let mockThreadAvailable = false;
let mockThreadResult: {
  available: boolean;
  items: { text: string; isFromMe: boolean }[];
} = { available: false, items: [] };
// Bulk last-message DIRECTION bridge (the "unread" source): OFF by default (phone / no bridge), so
// every conversation is "direction unknown" ⇒ rest. A test flips these to exercise the unread tier.
let mockDirectionsAvailable = false;
let mockDirectionsResult: {
  available: boolean;
  directions: { personId: string; lastMessageAt: number; isFromMe: boolean }[];
} = { available: false, directions: [] };
jest.mock('@/lib/messages-bridge', () => ({
  isMessagesThreadAvailable: () => mockThreadAvailable,
  getThread: () => Promise.resolve(mockThreadResult),
  isRecentDirectionsAvailable: () => mockDirectionsAvailable,
  getRecentDirections: () => Promise.resolve(mockDirectionsResult),
}));

const DAY_MS = 24 * 60 * 60 * 1000;

const makePerson = (id: string, name: string, extra: Partial<Person> = {}): Person =>
  ({
    id,
    name,
    initials: name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle: 'friends',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    phone: '5551234567',
    email: `${id}@example.com`,
    lastContactDays: 3,
    lastContactAt: Date.now() - 3 * DAY_MS,
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    score: 50,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
  }) as unknown as Person;

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <TodayStream />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const CAUGHT_UP_TITLE = "You're all caught up.";

type Marker =
  | { type: 'conversation'; id: string }
  | { type: 'card'; id: string; birthday: boolean }
  | { type: 'caughtUp' };

/** Flatten the rendered tree into the ordered stream markers it contains. */
function collectMarkers(tree: TestRenderer.ReactTestRenderer): Marker[] {
  const markers: Marker[] = [];
  const CARD = 'connect-card-';
  const ROW = 'conversation-row-';
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node === 'string') {
      if (node === CAUGHT_UP_TITLE) markers.push({ type: 'caughtUp' });
      return;
    }
    if (typeof node === 'object') {
      const n = node as { props?: Record<string, unknown>; children?: unknown };
      const testID = n.props?.testID;
      if (typeof testID === 'string' && testID.startsWith(CARD)) {
        const state = n.props?.accessibilityState as { selected?: boolean } | undefined;
        markers.push({ type: 'card', id: testID.slice(CARD.length), birthday: state?.selected === true });
      } else if (typeof testID === 'string' && testID.startsWith(ROW)) {
        markers.push({ type: 'conversation', id: testID.slice(ROW.length) });
      }
      walk(n.children);
    }
  };
  walk(tree.toJSON());
  return markers;
}

/** The conversation row Pressable for a given person id. */
function rowFor(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `conversation-row-${id}`)[0];
}

/** The inline-reply toggle Pressable for a given person id. */
function replyToggleFor(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `conversation-reply-toggle-${id}`)[0];
}

/** The inline-reply TextInput for a given person id (present only once the reply is expanded). */
function replyInputFor(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `conversation-reply-input-${id}`)[0];
}

/** The inline-reply Send button for a given (display) name. */
function sendReplyButton(tree: TestRenderer.ReactTestRenderer, name: string) {
  return tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === `Send reply to ${name}`,
  )[0];
}

/** Expand the reply for a row, type `text`, then invoke Send — flushing the async send in act(). */
async function openTypeAndSend(
  tree: TestRenderer.ReactTestRenderer,
  id: string,
  name: string,
  text: string,
): Promise<void> {
  act(() => {
    replyToggleFor(tree, id).props.onPress();
  });
  act(() => {
    replyInputFor(tree, id).props.onChangeText(text);
  });
  await act(async () => {
    await sendReplyButton(tree, name).props.onPress();
  });
}

/** Concatenate every rendered text string in the tree (the FlatList tree isn't
 *  JSON-serializable — a context Provider prop is circular — so walk instead). */
function treeText(tree: TestRenderer.ReactTestRenderer): string {
  let text = '';
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node === 'string') {
      text += node;
      return;
    }
    if (typeof node === 'object') {
      walk((node as { children?: unknown }).children);
    }
  };
  walk(tree.toJSON());
  return text;
}

/** Find the first accessible button whose rendered label contains `label`. */
function findButtonByLabel(tree: TestRenderer.ReactTestRenderer, label: string) {
  const contains = (instance: TestRenderer.ReactTestInstance): boolean => {
    const stack: (TestRenderer.ReactTestInstance | string)[] = [...instance.children];
    while (stack.length > 0) {
      const node = stack.pop();
      if (typeof node === 'string') {
        if (node.includes(label)) return true;
        continue;
      }
      if (node) stack.push(...node.children);
    }
    return false;
  };
  return tree.root.findAll((n) => n.props.accessibilityRole === 'button').find(contains);
}

describe('TodayStream', () => {
  afterEach(() => {
    mockStartAssistant.mockClear();
    mockPush.mockClear();
    mockNudges = [];
    mockPeople = [];
    mockSettings = {};
    mockThreadAvailable = false;
    mockThreadResult = { available: false, items: [] };
    mockDirectionsAvailable = false;
    mockDirectionsResult = { available: false, directions: [] };
    mockAddTouchpoint.mockClear();
    mockSendDesktopMessage.mockClear().mockResolvedValue({ ok: true });
    mockOpenDesktopTextComposer.mockClear().mockResolvedValue(true);
    mockOpenText.mockClear().mockResolvedValue(true);
    mockIsWhatsappAutoSendAvailable.mockClear().mockReturnValue(false);
    mockSendWhatsappAuto.mockClear().mockResolvedValue({ ok: false, status: 'unsupported' });
  });

  it('should render the inbox header', () => {
    mockPeople = [];

    const tree = render();
    const text = treeText(tree);

    expect(text).toContain('inbox');
  });

  it('should surface a recent contact as a conversation row', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    const row = rowFor(tree, 'amy');

    expect(row).toBeDefined();
  });

  it('should always render the caught-up marker', () => {
    mockPeople = [];

    const tree = render();
    const markers = collectMarkers(tree);

    expect(markers.some((m) => m.type === 'caughtUp')).toBe(true);
  });

  it('should order a birthday card ahead of conversations and the caught-up marker', () => {
    const now = new Date();
    mockPeople = [
      makePerson('conv', 'Recent Friend'),
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    const tree = render();
    const markers = collectMarkers(tree);
    const bdayIndex = markers.findIndex((m) => m.type === 'card' && m.id === 'bday');
    const convIndex = markers.findIndex((m) => m.type === 'conversation' && m.id === 'conv');
    const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');

    expect(bdayIndex).toBe(0);
    expect(bdayIndex).toBeLessThan(convIndex);
    expect(convIndex).toBeLessThan(caughtUpIndex);
  });

  it('should lead with an unread conversation above the reminders block and read conversations', async () => {
    // Desktop bulk-direction bridge on: Amy messaged last (inbound ⇒ unread), Bob was replied to
    // (outbound ⇒ read). A birthday sits in the reminders block between them.
    const now = new Date();
    mockDirectionsAvailable = true;
    mockPeople = [
      makePerson('amy', 'Amy Adams', { lastContactAt: Date.now() - 1 * DAY_MS }),
      makePerson('bob', 'Bob Barker', { lastContactAt: Date.now() - 2 * DAY_MS }),
      makePerson('bday', 'Birthday Friend', {
        lastContactAt: Date.now() - 3 * DAY_MS,
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];
    mockDirectionsResult = {
      available: true,
      directions: [
        { personId: 'amy', lastMessageAt: Date.now() - 1 * DAY_MS, isFromMe: false },
        { personId: 'bob', lastMessageAt: Date.now() - 2 * DAY_MS, isFromMe: true },
      ],
    };

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    const markers = collectMarkers(tree);
    const amyIndex = markers.findIndex((m) => m.type === 'conversation' && m.id === 'amy');
    const bdayIndex = markers.findIndex((m) => m.type === 'card' && m.id === 'bday');
    const bobIndex = markers.findIndex((m) => m.type === 'conversation' && m.id === 'bob');

    // Unread (Amy) leads, then the birthday reminder, then the read conversation (Bob).
    expect(amyIndex).toBeLessThan(bdayIndex);
    expect(bdayIndex).toBeLessThan(bobIndex);
  });

  it('should treat conversations as read (rest, below reminders) when the direction bridge is absent', async () => {
    // No bulk-direction bridge (phone / plain browser): Amy's inbound message is unknowable, so she
    // is NOT promoted to the unread tier and stays below the birthday reminder.
    const now = new Date();
    mockDirectionsAvailable = false;
    mockPeople = [
      makePerson('amy', 'Amy Adams', { lastContactAt: Date.now() - 1 * DAY_MS }),
      makePerson('bday', 'Birthday Friend', {
        lastContactAt: Date.now() - 3 * DAY_MS,
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    const markers = collectMarkers(tree);
    const bdayIndex = markers.findIndex((m) => m.type === 'card' && m.id === 'bday');
    const amyIndex = markers.findIndex((m) => m.type === 'conversation' && m.id === 'amy');

    expect(bdayIndex).toBeLessThan(amyIndex);
  });

  it('should render a nudge person as a card, not also as a conversation row (dedupe)', () => {
    const dual = makePerson('dual', 'Dual Person', {
      circle: 'inner',
      intervalDays: 7,
      lastContactDays: 20,
      lastContactAt: Date.now() - 20 * DAY_MS,
      rhythmProgress: 1,
    });
    mockNudges = [dual];
    mockPeople = [dual];

    const tree = render();
    const markers = collectMarkers(tree);
    const asCard = markers.filter((m) => m.type === 'card' && m.id === 'dual');
    const asRow = markers.filter((m) => m.type === 'conversation' && m.id === 'dual');

    expect(asCard).toHaveLength(1);
    expect(asRow).toHaveLength(0);
  });

  it('should place the reconnect feed after the caught-up marker', () => {
    // A cadence-satisfied person is never a due nudge and, reached out to well
    // outside the recency window, is not a recent conversation either — so they
    // surface only as a reconnect card below the caught-up divider.
    mockPeople = [
      makePerson('reconnect', 'Reconnect Friend', {
        intervalDays: 14,
        lastContactDays: 120,
        lastContactAt: Date.now() - 120 * DAY_MS,
        rhythmProgress: 1,
      }),
    ];

    const tree = render();
    const markers = collectMarkers(tree);
    const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');
    const reconnectIndex = markers.findIndex((m) => m.type === 'card' && m.id === 'reconnect');

    expect(reconnectIndex).toBeGreaterThan(caughtUpIndex);
  });

  it('should open the person detail path when a conversation row is tapped', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    const row = rowFor(tree, 'amy');
    act(() => {
      row.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/person/amy');
  });

  it('should degrade to the usual-channel subtitle when no message bridge is available', () => {
    mockThreadAvailable = false;
    mockPeople = [makePerson('amy', 'Amy Adams', { channelLabel: 'usually texts' })];

    const tree = render();
    const text = treeText(tree);

    expect(text).toContain('usually texts');
  });

  it('should hydrate the last-message snippet from the desktop bridge', async () => {
    mockThreadAvailable = true;
    mockThreadResult = { available: true, items: [{ text: 'see you saturday', isFromMe: false }] };
    mockPeople = [makePerson('amy', 'Amy Adams')];

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    const text = treeText(tree);

    expect(text).toContain('see you saturday');
  });

  it('should launch the Assistant from the caught-up section CTA', () => {
    mockPeople = [];

    const tree = render();
    const assistantButton = findButtonByLabel(tree, 'Use Dunbar Assistant');
    act(() => {
      assistantButton?.props.onPress();
    });

    expect(mockStartAssistant).toHaveBeenCalledWith({ skipIntro: true });
  });

  // A11y is asserted on the rendered accessibility props (the repo renders via
  // react-test-renderer with no jsdom, so jest-axe can't inspect the RN tree).
  it('should expose each conversation row as a labelled button', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    const row = rowFor(tree, 'amy');

    expect(row.props.accessibilityRole).toBe('button');
    expect(row.props.accessibilityLabel).toBe('Open conversation with Amy Adams');
  });

  it('should offer an inline reply toggle on a conversation row, collapsed by default', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    const toggle = replyToggleFor(tree, 'amy');

    expect(toggle).toBeDefined();
    expect(toggle.props.accessibilityLabel).toBe('Reply to Amy Adams');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    // Collapsed: the composer input isn't mounted until the toggle is tapped.
    expect(replyInputFor(tree, 'amy')).toBeUndefined();
  });

  it('should not open the detail path when the reply toggle is tapped (in-stream compose)', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    act(() => {
      replyToggleFor(tree, 'amy').props.onPress();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(replyInputFor(tree, 'amy')).toBeDefined();
  });

  it('should send a Messages reply directly, log a touchpoint, and clear the input', async () => {
    // No per-friend / global channel + no WhatsApp bridge → the reply resolves to Messages.
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();
    await openTypeAndSend(tree, 'amy', 'Amy Adams', 'See you at 5');

    expect(mockSendDesktopMessage).toHaveBeenCalledWith('5551234567', 'See you at 5');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('amy', 'text');
    expect(replyInputFor(tree, 'amy').props.value).toBe('');
    expect(treeText(tree)).toContain('Sent ✓');
  });

  it('should route a WhatsApp-preferred friend to the auto-send bridge when it is available', async () => {
    mockIsWhatsappAutoSendAvailable.mockReturnValue(true);
    mockSendWhatsappAuto.mockResolvedValue({ ok: true, status: 'sent' });
    mockPeople = [makePerson('amy', 'Amy Adams', { preferredTextChannel: 'whatsapp' })];

    const tree = render();
    await openTypeAndSend(tree, 'amy', 'Amy Adams', 'Hi there');

    expect(mockSendWhatsappAuto).toHaveBeenCalledWith('5551234567', 'Hi there');
    expect(mockSendDesktopMessage).not.toHaveBeenCalled();
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('amy', 'text');
    expect(replyInputFor(tree, 'amy').props.value).toBe('');
  });

  it('should degrade to the WhatsApp prefill deep link when the auto-send bridge is absent', async () => {
    // WhatsApp-preferred but no desktop bridge → the plain `openText` prefill hand-off.
    mockIsWhatsappAutoSendAvailable.mockReturnValue(false);
    mockPeople = [makePerson('amy', 'Amy Adams', { preferredTextChannel: 'whatsapp' })];

    const tree = render();
    await openTypeAndSend(tree, 'amy', 'Amy Adams', 'Hi there');

    expect(mockOpenText).toHaveBeenCalledWith('whatsapp', '5551234567', 'Hi there');
    expect(mockSendWhatsappAuto).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('amy', 'text');
    expect(treeText(tree)).toContain('Opened in WhatsApp');
  });

  it('should fall back to the prefill and surface a grant hint on a bridge prefilled-only result', async () => {
    mockIsWhatsappAutoSendAvailable.mockReturnValue(true);
    mockSendWhatsappAuto.mockResolvedValue({
      ok: true,
      status: 'prefilled-only',
      reason: 'no-accessibility',
      needsAccessibilityPermission: true,
    });
    mockPeople = [makePerson('amy', 'Amy Adams', { preferredTextChannel: 'whatsapp' })];

    const tree = render();
    await openTypeAndSend(tree, 'amy', 'Amy Adams', 'Hi there');

    // Prefilled-only means the bridge already opened WhatsApp with the draft — no second open.
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('amy', 'text');
    expect(treeText(tree)).toContain('Opened in WhatsApp');
    expect(treeText(tree)).toContain('Accessibility');
  });

  it('should not render a reply affordance for a friend with no phone or handle', () => {
    mockPeople = [makePerson('amy', 'Amy Adams', { phone: undefined })];

    const tree = render();

    // Phone-less (and no email handle threaded into the stream) → nothing addressable, no reply.
    expect(replyToggleFor(tree, 'amy')).toBeUndefined();
    // The row itself still renders and still opens the detail path.
    expect(rowFor(tree, 'amy')).toBeDefined();
  });
});
