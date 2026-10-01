/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { getSetting, setSetting } from '@/data/repository';
import type { Person } from '@/data/types';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import { deriveNote } from '@/lib/rhythm';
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

// The compact reminder rows reach out through the shared `useReachOut` launcher,
// which otherwise pulls in the whole contacts / email / assistant stack. Stub it
// so the test can assert a reminder's trailing "Text" affordance INVOKES the
// launcher (and with which channel) without exercising the real hand-off.
const mockReachOut = jest.fn();
jest.mock('@/hooks/use-reach-out', () => ({
  useReachOut: () => ({ reachOut: mockReachOut, dialog: null }),
}));

const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

const mockAddTouchpoint = jest.fn();
const mockEnsureMessagesContact = jest.fn(async (..._args: unknown[]) => null);
const mockCreateManualPerson = jest.fn(async (..._args: unknown[]) => ({ id: 'p-new' }));
jest.mock('@/data/repository', () => ({
  getSettingSync: () => undefined,
  getSetting: jest.fn(async () => undefined),
  setSetting: jest.fn(async () => {}),
  addTouchpoint: (...args: unknown[]) => mockAddTouchpoint(...args),
  ensureMessagesContact: (...args: unknown[]) => mockEnsureMessagesContact(...args),
  createOrRestoreManualPerson: (...args: unknown[]) => mockCreateManualPerson(...args),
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

// Desktop-shell + viewport gate for the two-pane (master/detail) layout. Both default
// to the single-pane path (no shell, phone-width) so every existing test keeps its
// navigate-on-press behaviour; the two-pane tests flip them on. `desktopRailInset`
// mirrors the real 188px rail so the width math matches production.
let mockIsDesktopShell = false;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktopShell,
  desktopRailInset: () => (mockIsDesktopShell ? 188 : 0),
  DESKTOP_RAIL_WIDTH: 188,
  setDesktopUnreadCount: jest.fn(),
}));

let mockWindowWidth = 390;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWindowWidth, height: 844, scale: 2, fontScale: 1 }),
}));

// The right pane renders the heavy ConversationSection (its own bridge/threads). Mock it
// to a marker exposing the props the pane threaded in, so the two-pane tests can assert
// the RIGHT person + prop mapping without exercising the desktop message stack in jsdom.
jest.mock('@/components/ConversationSection', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    ConversationSection: (props: Record<string, unknown>) => (
      <Text testID="conversation-section" {...props}>
        conversation-section
      </Text>
    ),
  };
});

let mockNudges: Person[] = [];
let mockPeople: Person[] = [];
let mockPeopleLoading = false;
let mockRecentPeople: Person[] = [];
let mockRecentlyUpdated: Person[] = [];
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useTodayData: () => ({ nudges: mockNudges }),
  usePeople: () => mockPeople,
  // Loaded by default in tests (no deferred-scan flash to model): the caught-up
  // markers should render immediately for an empty account.
  usePeopleWithStatus: () => ({ value: mockPeople, loading: mockPeopleLoading }),
  // Fast first-paint subset. Empty by default so conversations come from `usePeopleWithStatus` exactly
  // as before; a test sets `mockRecentPeople` + `mockPeopleLoading` to exercise the recent-first path.
  useRecentConversationsWithStatus: () => ({ value: mockRecentPeople, loading: false }),
  // "Recently updated" reminder tier; empty by default so existing cases are unaffected.
  useRecentlyUpdatedPeople: () => mockRecentlyUpdated,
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
  items: { text: string; isFromMe: boolean; isGroup?: boolean }[];
} = { available: false, items: [] };
// Live-recency bridge (desktop). Off by default so existing tests keep the `lastContactAt` anchor;
// a test opts in by flipping `mockDirectionsAvailable` and supplying `mockDirections`.
let mockDirectionsAvailable = false;
let mockDirections: (ids: string[]) => {
  personId: string;
  lastMessageAt: number;
  isFromMe: boolean;
  unread?: boolean;
  channel?: 'messages' | 'whatsapp';
}[] = () => [];
// Unsaved 1:1 threads (unknown numbers) the same bridge read returns. Empty by default; a test opts in
// to exercise the "mirror the Messages inbox" tier.
let mockUnmatched: {
  handle: string;
  name: string | null;
  suggestedName?: string | null;
  lastMessageAt: number;
  isFromMe: boolean;
  unread: boolean;
  channel?: 'messages' | 'whatsapp';
}[] = [];
// Unread group threads the same bridge read returns. Empty by default; a test opts in to exercise the
// group tier of the unified inbox.
let mockGroups: {
  id: string;
  chatId?: number;
  channel: 'messages' | 'whatsapp';
  name: string;
  named: boolean;
  participantCount: number;
  lastMessageAt: number;
  isFromMe: boolean;
  unread: boolean;
  snippet: string;
}[] = [];
const mockOpenGroupThread = jest.fn(async () => ({ ok: true }));
jest.mock('@/lib/messages-bridge', () => ({
  isMessagesThreadAvailable: () => mockThreadAvailable,
  getThread: () => Promise.resolve(mockThreadResult),
  isRecentDirectionsAvailable: () => mockDirectionsAvailable,
  // No push in tests: the inbox falls back to its cache-served self-poll (the historical path these
  // tests exercise). `subscribeRecentDirections` is therefore never wired, but must exist as a no-op.
  isRecentDirectionsPushAvailable: () => false,
  subscribeRecentDirections: () => () => {},
  isOpenGroupAvailable: () => true,
  openGroupThread: (...args: unknown[]) => mockOpenGroupThread(...(args as [])),
  getRecentDirections: (ids: string[]) =>
    Promise.resolve(
      mockDirectionsAvailable
        ? {
            available: true,
            directions: mockDirections(ids),
            unmatched: mockUnmatched,
            groups: mockGroups,
          }
        : { available: false, directions: [], unmatched: [], groups: [] },
    ),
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
  | { type: 'reminder'; id: string }
  | { type: 'caughtUp' };

/** Flatten the rendered tree into the ordered stream markers it contains. */
function collectMarkers(tree: TestRenderer.ReactTestRenderer): Marker[] {
  const markers: Marker[] = [];
  const REMINDER = 'reminder-row-';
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
      if (typeof testID === 'string' && testID.startsWith(REMINDER)) {
        markers.push({ type: 'reminder', id: testID.slice(REMINDER.length) });
      } else if (typeof testID === 'string' && testID.startsWith(ROW)) {
        markers.push({ type: 'conversation', id: testID.slice(ROW.length) });
      }
      walk(n.children);
    }
  };
  walk(tree.toJSON());
  return markers;
}

/** The trailing reach-out ("Text") Pressable on a reminder row for a given person id. */
function reachOutFor(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `reminder-reach-${id}`)[0];
}

/** Every rendered brand bullseye glyph (prefixes a rhythm-status subtitle). */
function bullseyeGlyphs(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll((n) => n.props.testID === 'bullseye-glyph');
}

/** The conversation row Pressable for a given person id. */
function rowFor(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `conversation-row-${id}`)[0];
}

/** The inbox filter/sort tab Pressable ('all' | 'unread' | 'pinned' | 'archived'). */
function filterPill(tree: TestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll((n) => n.props.testID === `inbox-filter-${id}`)[0];
}

/** Press a filter tab, flushing the state update in act(). */
function pressFilter(tree: TestRenderer.ReactTestRenderer, id: string): void {
  act(() => {
    filterPill(tree, id).props.onPress();
  });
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
    mockPeopleLoading = false;
    mockRecentPeople = [];
    mockRecentlyUpdated = [];
    mockSettings = {};
    mockThreadAvailable = false;
    mockThreadResult = { available: false, items: [] };
    mockReachOut.mockClear();
    mockAddTouchpoint.mockClear();
    mockSendDesktopMessage.mockClear().mockResolvedValue({ ok: true });
    mockOpenDesktopTextComposer.mockClear().mockResolvedValue(true);
    mockOpenText.mockClear().mockResolvedValue(true);
    mockIsWhatsappAutoSendAvailable.mockClear().mockReturnValue(false);
    mockSendWhatsappAuto.mockClear().mockResolvedValue({ ok: false, status: 'unsupported' });
    mockIsDesktopShell = false;
    mockWindowWidth = 390;
    mockDirectionsAvailable = false;
    mockDirections = () => [];
    mockUnmatched = [];
    mockGroups = [];
    mockOpenGroupThread.mockClear();
    mockEnsureMessagesContact.mockClear();
    mockCreateManualPerson.mockClear();
    // Keep getSetting async-returning `undefined` by default; individual tests override per key.
    (getSetting as jest.Mock).mockImplementation(async () => undefined);
    (setSetting as jest.Mock).mockClear();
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

  describe('first-paint hydration', () => {
    const skeleton = (tree: TestRenderer.ReactTestRenderer) =>
      tree.root.findAll(
        (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Loading conversations',
      );

    it('shows the loading skeleton (not the caught-up marker) while the full scan is pending and nothing has loaded', () => {
      mockPeople = [];
      mockRecentPeople = [];
      mockPeopleLoading = true;

      const tree = render();

      expect(skeleton(tree).length).toBeGreaterThan(0);
      expect(collectMarkers(tree).some((m) => m.type === 'caughtUp')).toBe(false);
    });

    it('paints conversations from the fast recent query before the full scan resolves — no skeleton', () => {
      mockPeople = [];
      mockRecentPeople = [makePerson('rex', 'Rex Recent')];
      mockPeopleLoading = true;

      const tree = render();

      expect(rowFor(tree, 'rex')).toBeDefined();
      expect(skeleton(tree).length).toBe(0);
    });
  });

  it('should pin a birthday reminder to the top, above conversations and the caught-up marker', () => {
    const now = new Date();
    mockPeople = [
      // A genuinely recent thread (a couple hours ago) so it sits in the live inbox ABOVE the divider,
      // not down in the older-history tier.
      makePerson('conv', 'Recent Friend', { lastContactDays: 0, lastContactAt: Date.now() - 2 * 60 * 60 * 1000 }),
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    const tree = render();
    const markers = collectMarkers(tree);
    const bdayIndex = markers.findIndex((m) => m.type === 'reminder' && m.id === 'bday');
    const convIndex = markers.findIndex((m) => m.type === 'conversation' && m.id === 'conv');
    const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');

    // The birthday reminder leads the whole inbox now — even a recent conversation sits below it.
    expect(bdayIndex).toBe(0);
    expect(bdayIndex).toBeLessThan(convIndex);
    expect(convIndex).toBeLessThan(caughtUpIndex);
  });

  it('should render a nudge person as a reminder row, not also as a conversation row (dedupe)', () => {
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
    const asReminder = markers.filter((m) => m.type === 'reminder' && m.id === 'dual');
    const asRow = markers.filter((m) => m.type === 'conversation' && m.id === 'dual');

    expect(asReminder).toHaveLength(1);
    expect(asRow).toHaveLength(0);
  });

  it('should place the reconnect feed after the caught-up marker', () => {
    // A cadence-satisfied person is never a due nudge and, reached out to well
    // outside the recency window, is not a recent conversation either — so they
    // surface only as a reconnect reminder row below the caught-up divider.
    mockPeople = [
      makePerson('reconnect', 'Reconnect Friend', {
        intervalDays: 14,
        // Reached out to well outside the recency window (CONVERSATION_WINDOW_MS = 180d), so they're
        // not a recent conversation — only a reconnect reminder below the caught-up divider.
        lastContactDays: 240,
        lastContactAt: Date.now() - 240 * DAY_MS,
        rhythmProgress: 1,
      }),
    ];

    const tree = render();
    const markers = collectMarkers(tree);
    const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');
    const reconnectIndex = markers.findIndex((m) => m.type === 'reminder' && m.id === 'reconnect');

    expect(reconnectIndex).toBeGreaterThan(caughtUpIndex);
  });

  it('clears a 1:1 unread dot once the conversation is opened (locally marked read)', async () => {
    // chat.db is read-only to us, so opening an unread 1:1 records a local read (personId → its
    // lastMessageAt) and drops the dot — so it stays cleared after you move off, like Messages.
    mockPeople = [makePerson('unreadp', 'Unread Person')];
    mockDirectionsAvailable = true;
    const at = Date.now();
    mockDirections = () => [{ personId: 'unreadp', lastMessageAt: at, isFromMe: false, unread: true }];

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });

    // Unread on arrival: the dot is present.
    expect(
      tree.root.findAll((n) => n.props.testID === 'conversation-unread-unreadp').length,
    ).toBeGreaterThan(0);

    await act(async () => {
      rowFor(tree, 'unreadp').props.onPress();
    });

    // Opening it persists a local read (keyed by this person) and clears the dot on the next render.
    expect(setSetting).toHaveBeenCalled();
    const persisted = (setSetting as jest.Mock).mock.calls.at(-1)?.[1] as string;
    expect(persisted).toContain('unreadp');
    expect(
      tree.root.findAll((n) => n.props.testID === 'conversation-unread-unreadp'),
    ).toHaveLength(0);
  });

  it('drops a conversation the user removed from the inbox (local, reversible hide)', async () => {
    // "Remove from inbox" (right-click) can't touch Messages/WhatsApp — it hides the row HERE only,
    // persisted under `today_hidden_convos_v1` as personId → the lastMessageAt we hid at. The row stays
    // gone until a NEWER message than that arrives. Seed the hidden map and assert the row is filtered.
    const lastAt = Date.now() - 2 * DAY_MS;
    mockPeople = [
      makePerson('keep', 'Keep Person', { lastContactDays: 2, lastContactAt: lastAt }),
      makePerson('gone', 'Gone Person', { lastContactDays: 2, lastContactAt: lastAt }),
    ];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_hidden_convos_v1' ? JSON.stringify({ gone: Date.now() }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });

    const ids = collectMarkers(tree)
      .filter((m) => m.type === 'conversation')
      .map((m) => m.id);
    expect(ids).toContain('keep');
    expect(ids).not.toContain('gone');
  });

  it('renders the four inbox filter tabs', () => {
    mockPeople = [makePerson('amy', 'Amy Adams')];

    const tree = render();

    for (const f of ['all', 'unread', 'pinned', 'archived']) {
      expect(filterPill(tree, f)).toBeDefined();
    }
  });

  it('Unread filter lists only unread conversations (reminders/markers dropped)', async () => {
    // `a` is forced unread via the manual-unread overlay; `b` stays read. The Unread tab shows a flat
    // list of matching conversations — no caught-up marker, no reconnect.
    mockPeople = [
      makePerson('a', 'Alpha Person', { lastContactDays: 2, lastContactAt: Date.now() - 2 * DAY_MS }),
      makePerson('b', 'Beta Person', { lastContactDays: 2, lastContactAt: Date.now() - 2 * DAY_MS }),
    ];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_manual_unread_v1' ? JSON.stringify({ a: Date.now() }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    pressFilter(tree, 'unread');

    const markers = collectMarkers(tree);
    const ids = markers.filter((m) => m.type === 'conversation').map((m) => m.id);
    expect(ids).toEqual(['a']);
    expect(markers.some((m) => m.type === 'caughtUp')).toBe(false);
  });

  it('a manual "mark as unread" shows the blue dot on an otherwise-read 1:1', async () => {
    mockPeople = [makePerson('a', 'Alpha Person', { lastContactDays: 2, lastContactAt: Date.now() - 2 * DAY_MS })];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_manual_unread_v1' ? JSON.stringify({ a: Date.now() }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });

    expect(
      tree.root.findAll((n) => n.props.testID === 'conversation-unread-a').length,
    ).toBeGreaterThan(0);
  });

  it('sorts a pinned conversation above a more-recent unpinned one', async () => {
    // `b` is older but pinned; `a` is newer. Pins lead the conversation tier, so `b` sorts first.
    mockPeople = [
      makePerson('a', 'Alpha Person', { lastContactDays: 1, lastContactAt: Date.now() - 1 * DAY_MS }),
      makePerson('b', 'Beta Person', { lastContactDays: 5, lastContactAt: Date.now() - 5 * DAY_MS }),
    ];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_pinned_convos_v1' ? JSON.stringify({ b: Date.now() }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });

    const ids = collectMarkers(tree)
      .filter((m) => m.type === 'conversation')
      .map((m) => m.id);
    expect(ids.indexOf('b')).toBeLessThan(ids.indexOf('a'));

    // A pinned row wears a visible "Pinned" indicator; only the one pinned row (`b`) has it. Scope to
    // host nodes so the composite + host pair from the glyph counts once.
    expect(
      tree.root.findAll(
        (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Pinned',
      ).length,
    ).toBe(1);
  });

  it('Pinned filter lists only pinned conversations', async () => {
    mockPeople = [
      makePerson('a', 'Alpha Person', { lastContactDays: 2, lastContactAt: Date.now() - 2 * DAY_MS }),
      makePerson('b', 'Beta Person', { lastContactDays: 2, lastContactAt: Date.now() - 2 * DAY_MS }),
    ];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_pinned_convos_v1' ? JSON.stringify({ b: Date.now() }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    pressFilter(tree, 'pinned');

    const ids = collectMarkers(tree)
      .filter((m) => m.type === 'conversation')
      .map((m) => m.id);
    expect(ids).toEqual(['b']);
  });

  it('Archived filter surfaces archived rows that the inbox hides', async () => {
    // `arch` is archived (dropped from the default inbox) and `keep` is not. The Archived tab flips it:
    // it lists the archived row and excludes the active one.
    const at = Date.now();
    mockPeople = [
      makePerson('keep', 'Keep Person', { lastContactDays: 2, lastContactAt: at - 2 * DAY_MS }),
      makePerson('arch', 'Archived Person', { lastContactDays: 2, lastContactAt: at - 2 * DAY_MS }),
    ];
    (getSetting as jest.Mock).mockImplementation(async (key: string) =>
      key === 'today_hidden_convos_v1' ? JSON.stringify({ arch: at }) : undefined,
    );

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });

    // Default (All) view hides the archived row…
    let ids = collectMarkers(tree)
      .filter((m) => m.type === 'conversation')
      .map((m) => m.id);
    expect(ids).toContain('keep');
    expect(ids).not.toContain('arch');

    // …the Archived tab shows only it.
    pressFilter(tree, 'archived');
    ids = collectMarkers(tree)
      .filter((m) => m.type === 'conversation')
      .map((m) => m.id);
    expect(ids).toEqual(['arch']);
  });

  it('should NOT render a trailing reach-out ("Text") affordance on a reminder row', () => {
    const now = new Date();
    mockPeople = [
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    const tree = render();

    // The trailing "Text" button was removed; the row is pressable on its own.
    expect(reachOutFor(tree, 'bday')).toBeUndefined();
    expect(mockReachOut).not.toHaveBeenCalled();
  });

  it('should show the birthday subtitle wording on a birthday reminder row', () => {
    const now = new Date();
    mockPeople = [
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    const tree = render();

    expect(treeText(tree)).toContain('🎂 Birthday today');
  });

  it('should show a recently-updated friend as a pinned reminder row with the "Updated their info" subtitle', () => {
    const updated = makePerson('upd', 'Updated Friend');
    mockPeople = [updated];
    mockRecentlyUpdated = [updated];

    const tree = render();

    // Rendered as a reminder row (like a birthday) with its own subtitle wording.
    expect(treeText(tree)).toContain('✦ Updated their info');
    expect(tree.root.findByProps({ testID: 'reminder-row-upd' })).toBeTruthy();
  });

  it('should show the rhythm/channel subtitle on a nudge reminder row', () => {
    const dual = makePerson('dual', 'Dual Person', {
      circle: 'inner',
      intervalDays: 7,
      lastContactDays: 20,
      lastContactAt: Date.now() - 20 * DAY_MS,
      rhythmProgress: 1,
      channelLabel: 'usually texts',
    });
    mockNudges = [dual];
    mockPeople = [dual];

    const tree = render();
    // The nudge subtitle is the rhythm reason, degrading to the usual-channel label.
    const expected =
      deriveNote({
        circle: dual.circle,
        cadence: dual.cadence,
        lastContactDays: dual.lastContactDays,
        intervalDays: dual.intervalDays,
      })?.note ?? dual.channelLabel;

    expect(treeText(tree)).toContain(expected);
  });

  it('should prefix a nudge rhythm-status subtitle with the brand bullseye glyph', () => {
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
    // The rhythm note is a live `deriveNote` string → the glyph sits beside it.
    const rhythmNote = deriveNote({
      circle: dual.circle,
      cadence: dual.cadence,
      lastContactDays: dual.lastContactDays,
      intervalDays: dual.intervalDays,
    })?.note;

    expect(rhythmNote).toBeTruthy();
    expect(treeText(tree)).toContain(rhythmNote!);
    expect(bullseyeGlyphs(tree).length).toBeGreaterThanOrEqual(1);
  });

  it('should NOT prefix the birthday subtitle with the bullseye glyph', () => {
    const now = new Date();
    mockPeople = [
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
        // Comfortably in rhythm so this person never surfaces as a nudge/reconnect
        // rhythm row elsewhere — only the birthday reminder (no glyph).
        lastContactDays: 1,
        intervalDays: 365,
      }),
    ];

    const tree = render();

    expect(treeText(tree)).toContain('🎂 Birthday today');
    expect(bullseyeGlyphs(tree)).toHaveLength(0);
  });

  it('should open the person detail path when a reminder row body is tapped', () => {
    const now = new Date();
    mockPeople = [
      makePerson('bday', 'Birthday Friend', {
        birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
      }),
    ];

    const tree = render();
    const row = tree.root.findAll((n) => n.props.testID === 'reminder-row-bday')[0];
    act(() => {
      row.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/person/bday');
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

  it("previews a person's DIRECT message, never a group message they're in", async () => {
    // A person's thread folds in the group chats they're in, so the newest item can be a group
    // message. The 1:1 row must preview their newest DIRECT message — the group has its own row.
    mockThreadAvailable = true;
    mockThreadResult = {
      available: true,
      items: [
        { text: 'sustained release is what I meant', isFromMe: false, isGroup: false },
        { text: 'We will figure it out. We are not the first', isFromMe: false, isGroup: true },
      ],
    };
    mockPeople = [makePerson('geoff', 'Geoffrey Winters')];

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <TodayStream />
        </SafeAreaProvider>,
      );
    });
    const text = treeText(tree);

    expect(text).toContain('sustained release is what I meant');
    expect(text).not.toContain('We will figure it out');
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

  // ── Desktop two-pane (master/detail) layout ──
  // Gated on the desktop shell AND a wide-enough usable width (window − 188px rail ≥ 900).
  // Enable it by flipping the shell flag on and widening the mocked window past the breakpoint.
  describe('two-pane (desktop master/detail)', () => {
    /** The mocked ConversationSection marker (only mounted in two-pane mode with a selection). */
    const conversationSection = (tree: TestRenderer.ReactTestRenderer) =>
      tree.root.findAll((n) => n.props.testID === 'conversation-section')[0];

    function enableTwoPane(): void {
      mockIsDesktopShell = true;
      // 188 rail + 900 usable = 1088; go comfortably above the breakpoint.
      mockWindowWidth = 1400;
    }

    it('should keep navigating on row press in single-pane mode (behaviour preserved)', () => {
      // Wide window but NOT the desktop shell → single-pane; a press must still navigate.
      mockIsDesktopShell = false;
      mockWindowWidth = 1400;
      mockPeople = [makePerson('amy', 'Amy Adams')];

      const tree = render();
      act(() => {
        rowFor(tree, 'amy').props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith('/person/amy');
      // No split pane in single-pane mode.
      expect(conversationSection(tree)).toBeUndefined();
    });

    it('should stay single-pane in the shell when the viewport is too narrow', () => {
      mockIsDesktopShell = true;
      // 700 − 188 rail = 512 usable, below the 900 breakpoint → single-pane.
      mockWindowWidth = 700;
      mockPeople = [makePerson('amy', 'Amy Adams')];

      const tree = render();
      act(() => {
        rowFor(tree, 'amy').props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith('/person/amy');
    });

    it('should show the empty-state placeholder when nothing is selected', () => {
      enableTwoPane();
      mockPeople = [makePerson('amy', 'Amy Adams')];

      const tree = render();

      expect(
        tree.root.findAll((n) => n.props.testID === 'today-two-pane-empty')[0],
      ).toBeDefined();
      // Nothing selected yet → no chat rendered.
      expect(conversationSection(tree)).toBeUndefined();
      expect(treeText(tree)).toContain('Select a conversation');
    });

    it('should select the person and render their ConversationSection on row press (no navigation)', () => {
      enableTwoPane();
      mockPeople = [makePerson('amy', 'Amy Adams', { email: 'amy@example.com' })];

      const tree = render();
      act(() => {
        rowFor(tree, 'amy').props.onPress();
      });

      // Two-pane: the press SELECTS instead of navigating.
      expect(mockPush).not.toHaveBeenCalled();
      const section = conversationSection(tree);
      expect(section).toBeDefined();
      // The right pane threads the SAME prop mapping person/[id].tsx uses.
      expect(section.props.personId).toBe('amy');
      expect(section.props.personName).toBe('Amy Adams');
      expect(section.props.handle).toBe('5551234567'); // phone ?? email
      expect(section.props.phone).toBe('5551234567');
      // The pane renders the chat full-height (compose pinned to the bottom), unlike the embedded
      // person-detail usage, so it passes the fillHeight flag.
      expect(section.props.fillHeight).toBe(true);
      // The empty placeholder is gone once a chat is shown.
      expect(
        tree.root.findAll((n) => n.props.testID === 'today-two-pane-empty')[0],
      ).toBeUndefined();
    });

    it('should fall back to email as the handle when a friend has no phone', () => {
      enableTwoPane();
      mockPeople = [makePerson('amy', 'Amy Adams', { phone: undefined, email: 'amy@x.com' })];

      const tree = render();
      act(() => {
        rowFor(tree, 'amy').props.onPress();
      });

      const section = conversationSection(tree);
      expect(section.props.handle).toBe('amy@x.com');
      expect(section.props.phone).toBeUndefined();
    });

    it('should select from a reminder row press and open the right pane', () => {
      enableTwoPane();
      const now = new Date();
      mockPeople = [
        makePerson('bday', 'Birthday Friend', {
          birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
        }),
      ];

      const tree = render();
      act(() => {
        tree.root.findAll((n) => n.props.testID === 'reminder-row-bday')[0].props.onPress();
      });

      expect(mockPush).not.toHaveBeenCalled();
      expect(conversationSection(tree).props.personId).toBe('bday');
    });

    it('should hide the inline reply affordance in two-pane mode (right pane composes)', () => {
      enableTwoPane();
      mockPeople = [makePerson('amy', 'Amy Adams')];

      const tree = render();

      // The inline quick-reply is redundant beside the right-pane composer.
      expect(replyToggleFor(tree, 'amy')).toBeUndefined();
    });

    it('should open the full person detail from the right-pane header', () => {
      enableTwoPane();
      mockPeople = [makePerson('amy', 'Amy Adams')];

      const tree = render();
      act(() => {
        rowFor(tree, 'amy').props.onPress();
      });
      const header = tree.root.findAll((n) => n.props.testID === 'right-pane-header-amy')[0];
      act(() => {
        header.props.onPress();
      });

      expect(mockPush).toHaveBeenCalledWith('/person/amy');
    });
  });

  // Threads from numbers that aren't saved contacts. The inbox mirrors Messages, so these must be
  // VISIBLE — but only a Contacts-nameable one may be auto-filed into the "New" circle.
  describe('unsaved threads (unknown numbers)', () => {
    const UNKNOWN = '+16176530757';

    // These are the only tests that arm the bridge poll, which sets a 15s interval cleared on unmount.
    // Tear the tree down so the timer never outlives the test (a leaked one keeps the jest worker alive).
    let mounted: TestRenderer.ReactTestRenderer | null = null;
    afterEach(() => {
      if (mounted) {
        const tree = mounted;
        act(() => tree.unmount());
      }
      mounted = null;
    });

    /**
     * Render with the desktop bridge on, flushing the async recent-directions read. Always seeds one
     * saved person: the poll only arms when there's at least one person to scope the read to.
     */
    async function renderWithBridge(): Promise<TestRenderer.ReactTestRenderer> {
      mockDirectionsAvailable = true;
      if (mockPeople.length === 0) mockPeople = [makePerson('amy', 'Amy Adams')];
      let tree!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        tree = TestRenderer.create(
          <SafeAreaProvider initialMetrics={metrics}>
            <TodayStream />
          </SafeAreaProvider>,
        );
      });
      mounted = tree;
      return tree;
    }

    it('should surface an unknown number as a conversation row, titled with its formatted number', async () => {
      mockPeople = [makePerson('amy', 'Amy Adams')];
      mockUnmatched = [
        { handle: UNKNOWN, name: null, lastMessageAt: Date.now(), isFromMe: false, unread: true },
      ];

      const tree = await renderWithBridge();

      expect(rowFor(tree, `unsaved:${UNKNOWN}`)).toBeDefined();
      expect(treeText(tree)).toContain('+1 (617) 653-0757');
    });

    it('should NOT file an un-nameable unknown number as a contact', async () => {
      mockPeople = [];
      mockUnmatched = [
        { handle: UNKNOWN, name: null, lastMessageAt: Date.now(), isFromMe: false, unread: true },
      ];

      await renderWithBridge();

      // Visible above, but never written: an unnamed number is a business / robocall until the user
      // says otherwise, so the "New" circle stays clean.
      expect(mockEnsureMessagesContact).not.toHaveBeenCalled();
    });

    it('should auto-file an unsaved thread macOS Contacts could name', async () => {
      mockPeople = [];
      mockUnmatched = [
        {
          handle: '+15551112222',
          name: 'Paul Smith',
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: false,
        },
      ];

      await renderWithBridge();

      expect(mockEnsureMessagesContact).toHaveBeenCalledWith(
        expect.objectContaining({ handle: '+15551112222', name: 'Paul Smith' }),
      );
    });

    it('should file the contact and open its drawer when an unsaved row is pressed (single-pane)', async () => {
      mockPeople = [];
      mockUnmatched = [
        { handle: UNKNOWN, name: null, lastMessageAt: Date.now(), isFromMe: false, unread: true },
      ];

      const tree = await renderWithBridge();
      await act(async () => {
        rowFor(tree, `unsaved:${UNKNOWN}`).props.onPress();
      });

      expect(mockCreateManualPerson).toHaveBeenCalledWith(
        expect.objectContaining({ name: '+1 (617) 653-0757', phone: UNKNOWN }),
      );
      expect(mockPush).toHaveBeenCalledWith('/person/p-new');
    });

    it('should offer "Add contact" (not "View profile") in the two-pane detail header', async () => {
      // Two-pane gate: inside the desktop shell and wide enough to split (see TWO_PANE_MIN_WIDTH).
      mockIsDesktopShell = true;
      mockWindowWidth = 1400;
      mockUnmatched = [
        { handle: UNKNOWN, name: null, lastMessageAt: Date.now(), isFromMe: false, unread: true },
      ];

      const tree = await renderWithBridge();
      act(() => {
        rowFor(tree, `unsaved:${UNKNOWN}`).props.onPress();
      });

      const header = tree.root.findAll(
        (n) => n.props.testID === `right-pane-add-contact-${UNKNOWN}`,
      )[0];
      expect(header).toBeDefined();
      const text = treeText(tree);
      expect(text).toContain('Add contact');
      expect(text).not.toContain('View profile');
      // The pane still reads the real thread — addressed by handle, since there's no person id.
      const pane = tree.root.findAll((n) => n.props.testID === 'conversation-section')[0];
      expect(pane.props.handle).toBe(UNKNOWN);
    });

    it('files a suggested unsaved thread under the self-introduced name (Accept)', async () => {
      // The counterpart signed "-Dan Levitan": pressing the row files them under that name, not the
      // bare number — the "Add contact" IS the accept, prefilled with the suggestion.
      mockPeople = [];
      mockUnmatched = [
        {
          handle: UNKNOWN,
          name: null,
          suggestedName: 'Dan Levitan',
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
        },
      ];

      const tree = await renderWithBridge();
      await act(async () => {
        rowFor(tree, `unsaved:${UNKNOWN}`).props.onPress();
      });

      expect(mockCreateManualPerson).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Dan Levitan', phone: UNKNOWN }),
      );
    });

    it('dismisses a self-introduced-name suggestion, persisting it and reverting to the number', async () => {
      mockIsDesktopShell = true;
      mockWindowWidth = 1400;
      mockUnmatched = [
        {
          handle: UNKNOWN,
          name: null,
          suggestedName: 'Dan Levitan',
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
        },
      ];

      const tree = await renderWithBridge();
      act(() => {
        rowFor(tree, `unsaved:${UNKNOWN}`).props.onPress();
      });

      // The suggestion titles the thread and offers a dismiss affordance.
      expect(treeText(tree)).toContain('Dan Levitan');
      const dismiss = tree.root.findAll(
        (n) => n.props.testID === `right-pane-dismiss-suggestion-${UNKNOWN}`,
      )[0];
      expect(dismiss).toBeDefined();

      await act(async () => {
        dismiss.props.onPress();
      });

      // Persisted so it won't re-suggest, and the row reverts to the bare formatted number.
      expect(setSetting).toHaveBeenCalledWith(
        'today_selfintro_dismissed_v1',
        expect.stringContaining(UNKNOWN),
      );
      const text = treeText(tree);
      expect(text).not.toContain('Dan Levitan');
      expect(text).toContain('+1 (617) 653-0757');
    });
  });

  // GROUP threads: the inbox mirrors the group activity Messages + WhatsApp show, as read-only rows
  // (no reply/profile, since a group has no single addressable contact). Read AND unread recent groups
  // surface (like 1:1s); each carries its own `unread` flag so only unread ones show the dot.
  describe('group threads', () => {
    let mounted: TestRenderer.ReactTestRenderer | null = null;
    afterEach(() => {
      if (mounted) {
        const tree = mounted;
        act(() => tree.unmount());
      }
      mounted = null;
    });

    async function renderWithGroups(): Promise<TestRenderer.ReactTestRenderer> {
      mockDirectionsAvailable = true;
      if (mockPeople.length === 0) mockPeople = [makePerson('amy', 'Amy Adams')];
      let tree!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        tree = TestRenderer.create(
          <SafeAreaProvider initialMetrics={metrics}>
            <TodayStream />
          </SafeAreaProvider>,
        );
      });
      mounted = tree;
      return tree;
    }

    it('should surface an unread group as a row with its name, source tag, and snippet', async () => {
      mockGroups = [
        {
          id: 'g!chatguid',
          channel: 'whatsapp',
          name: 'Casa Simpática',
          named: true,
          participantCount: 0,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: 'see you at 8',
        },
      ];

      const tree = await renderWithGroups();
      const text = treeText(tree);

      expect(text).toContain('Casa Simpática');
      expect(text).toContain('WhatsApp');
      expect(text).toContain('see you at 8');
    });

    it('should surface an already-READ group as a row but WITHOUT the unread dot', async () => {
      // Read groups behave like read 1:1s: they still appear in the inbox (recency-ordered), they just
      // don't carry the blue dot and don't feed the unread count.
      const groupId = 'group:whatsapp:g!readgroup@g.us';
      mockGroups = [
        {
          id: 'g!readgroup@g.us',
          channel: 'whatsapp',
          name: 'Read Group',
          named: true,
          participantCount: 0,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: false,
          snippet: 'already caught up',
        },
      ];

      const tree = await renderWithGroups();
      // The row is present…
      expect(
        tree.root.findAll((n) => n.props.testID === `group-row-${groupId}`).length,
      ).toBeGreaterThan(0);
      // …but there's no unread dot for it.
      expect(
        tree.root.findAll((n) => n.props.testID === `group-unread-${groupId}`),
      ).toHaveLength(0);
      expect(treeText(tree)).toContain('Read Group');
    });

    it('should open the group in its native app when tapped (no in-app reply/profile path)', async () => {
      mockGroups = [
        {
          id: 'g!chatguid',
          channel: 'messages',
          name: 'BAJA BOYZ MOTO',
          named: true,
          participantCount: 5,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: '',
        },
      ];

      const tree = await renderWithGroups();

      const groupId = 'group:messages:g!chatguid';
      // A group is never a `conversation-row-*` (person nav) and never offers a reply toggle — it has no
      // single addressable contact. It IS its own `group-row-*` button that surfaces the native app.
      expect(
        tree.root.findAll((n) => n.props.testID === `conversation-row-${groupId}`),
      ).toHaveLength(0);
      expect(
        tree.root.findAll((n) => n.props.testID === `conversation-reply-toggle-${groupId}`),
      ).toHaveLength(0);
      // Falls back to a member count when there's no readable snippet.
      expect(treeText(tree)).toContain('5 people');

      const row = tree.root.findAll((n) => n.props.testID === `group-row-${groupId}`)[0];
      expect(row).toBeDefined();
      act(() => {
        row.props.onPress();
      });
      expect(mockOpenGroupThread).toHaveBeenCalledWith('messages');
    });

    it('should route a WhatsApp group tap to WhatsApp', async () => {
      mockGroups = [
        {
          id: 'g!wajid@g.us',
          channel: 'whatsapp',
          name: 'Casa Simpática',
          named: true,
          participantCount: 0,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: 'hola',
        },
      ];

      const tree = await renderWithGroups();
      const row = tree.root.findAll(
        (n) => n.props.testID === 'group-row-group:whatsapp:g!wajid@g.us',
      )[0];
      act(() => {
        row.props.onPress();
      });
      expect(mockOpenGroupThread).toHaveBeenCalledWith('whatsapp');
    });

    it('clears a group unread dot once it is opened (locally marked read)', async () => {
      const groupId = 'group:messages:g!readme';
      mockGroups = [
        {
          id: 'g!readme',
          channel: 'messages',
          name: 'BAJA BOYZ MOTO',
          named: true,
          participantCount: 3,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: 'ride at noon',
        },
      ];

      const tree = await renderWithGroups();
      // Unread on arrival: the dot is present.
      expect(
        tree.root.findAll((n) => n.props.testID === `group-unread-${groupId}`).length,
      ).toBeGreaterThan(0);

      const row = tree.root.findAll((n) => n.props.testID === `group-row-${groupId}`)[0];
      await act(async () => {
        row.props.onPress();
      });

      // Opening it persists a local read (keyed by this group id) and clears the dot on the next render.
      expect(setSetting).toHaveBeenCalled();
      const persisted = (setSetting as jest.Mock).mock.calls.at(-1)?.[1] as string;
      expect(persisted).toContain(groupId);
      expect(
        tree.root.findAll((n) => n.props.testID === `group-unread-${groupId}`),
      ).toHaveLength(0);
    });

    it('should open an iMessage group in the right pane in two-pane mode (read-only, by chatId)', async () => {
      mockIsDesktopShell = true;
      mockWindowWidth = 1400;
      mockThreadAvailable = true;
      mockGroups = [
        {
          id: 'g!chatguid',
          chatId: 200,
          channel: 'messages',
          name: 'BAJA BOYZ MOTO',
          named: true,
          participantCount: 5,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: 'ride sunday',
        },
      ];

      const tree = await renderWithGroups();
      const row = tree.root.findAll(
        (n) => n.props.testID === 'group-row-group:messages:g!chatguid',
      )[0];
      act(() => {
        row.props.onPress();
      });

      // Hosted in-app (right pane), NOT surfaced to the native app.
      expect(mockOpenGroupThread).not.toHaveBeenCalled();
      const section = tree.root.findAll((n) => n.props.testID === 'conversation-section')[0];
      expect(section).toBeDefined();
      expect(section.props.readOnly).toBe(true);
      expect(section.props.groupChatId).toBe(200);
      expect(section.props.whatsappGroupJid).toBeUndefined();
      expect(section.props.personName).toBe('BAJA BOYZ MOTO');
    });

    it('should open a WhatsApp group in the right pane in two-pane mode (read-only, by JID)', async () => {
      mockIsDesktopShell = true;
      mockWindowWidth = 1400;
      mockThreadAvailable = true;
      mockGroups = [
        {
          id: 'wa@g.us',
          channel: 'whatsapp',
          name: 'Casa Simpática',
          named: true,
          participantCount: 0,
          lastMessageAt: Date.now(),
          isFromMe: false,
          unread: true,
          snippet: 'hola',
        },
      ];

      const tree = await renderWithGroups();
      const row = tree.root.findAll((n) => n.props.testID === 'group-row-group:whatsapp:wa@g.us')[0];
      act(() => {
        row.props.onPress();
      });

      expect(mockOpenGroupThread).not.toHaveBeenCalled();
      const section = tree.root.findAll((n) => n.props.testID === 'conversation-section')[0];
      expect(section).toBeDefined();
      expect(section.props.readOnly).toBe(true);
      expect(section.props.whatsappGroupJid).toBe('wa@g.us');
      expect(section.props.groupChatId).toBeUndefined();
    });
  });

  describe('WhatsApp conversations', () => {
    // The bridge now merges WhatsApp into the same directions envelope, so these tests arm the poll
    // (a 15s interval) — tear the tree down so the timer never outlives the test.
    let mounted: TestRenderer.ReactTestRenderer | null = null;
    afterEach(() => {
      if (mounted) {
        const tree = mounted;
        act(() => tree.unmount());
      }
      mounted = null;
    });

    async function renderWithDirections(): Promise<TestRenderer.ReactTestRenderer> {
      mockDirectionsAvailable = true;
      let tree!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        tree = TestRenderer.create(
          <SafeAreaProvider initialMetrics={metrics}>
            <TodayStream />
          </SafeAreaProvider>,
        );
      });
      mounted = tree;
      return tree;
    }

    it('should surface a conversation whose only recent message is on WhatsApp', async () => {
      // The reported bug: WhatsApp messages never reached Today. The card's own anchor is months
      // stale, so ONLY the live WhatsApp direction can put this row in the conversation tier.
      mockPeople = [
        makePerson('amy', 'Amy Adams', { lastContactAt: Date.now() - 120 * DAY_MS }),
      ];
      mockDirections = () => [
        {
          personId: 'amy',
          lastMessageAt: Date.now() - 60 * 1000,
          isFromMe: false,
          unread: true,
          channel: 'whatsapp',
        },
      ];

      const tree = await renderWithDirections();

      expect(rowFor(tree, 'amy')).toBeDefined();
      expect(collectMarkers(tree)).toContainEqual({ type: 'conversation', id: 'amy' });
    });

    it('should reply on WhatsApp when that is where their newest message arrived', async () => {
      // No per-friend preference: without the live channel the resolver would fall through to the
      // global default and answer a WhatsApp-only thread over SMS.
      mockIsWhatsappAutoSendAvailable.mockReturnValue(true);
      mockSendWhatsappAuto.mockResolvedValue({ ok: true, status: 'sent' });
      mockPeople = [makePerson('amy', 'Amy Adams')];
      mockDirections = () => [
        {
          personId: 'amy',
          lastMessageAt: Date.now() - 60 * 1000,
          isFromMe: false,
          unread: true,
          channel: 'whatsapp',
        },
      ];

      const tree = await renderWithDirections();
      await openTypeAndSend(tree, 'amy', 'Amy Adams', 'Hi there');

      expect(mockSendWhatsappAuto).toHaveBeenCalledWith('5551234567', 'Hi there');
      expect(mockSendDesktopMessage).not.toHaveBeenCalled();
    });

    it('should let an explicit per-friend channel outrank the live one', async () => {
      // Precedence check: they wrote from WhatsApp, but the user pinned this friend to Messages.
      mockPeople = [makePerson('amy', 'Amy Adams', { preferredTextChannel: 'messages' })];
      mockDirections = () => [
        {
          personId: 'amy',
          lastMessageAt: Date.now() - 60 * 1000,
          isFromMe: false,
          unread: true,
          channel: 'whatsapp',
        },
      ];

      const tree = await renderWithDirections();
      await openTypeAndSend(tree, 'amy', 'Amy Adams', 'See you at 5');

      expect(mockSendDesktopMessage).toHaveBeenCalledWith('5551234567', 'See you at 5');
      expect(mockSendWhatsappAuto).not.toHaveBeenCalled();
    });

    it('should fall back to the global default when no channel is known (older desktop build)', async () => {
      // `channel` is absent on a pre-merge desktop build; the resolver must behave exactly as before
      // rather than treating "unknown" as WhatsApp.
      mockPeople = [makePerson('amy', 'Amy Adams')];
      mockDirections = () => [
        { personId: 'amy', lastMessageAt: Date.now() - 60 * 1000, isFromMe: false, unread: true },
      ];

      const tree = await renderWithDirections();
      await openTypeAndSend(tree, 'amy', 'Amy Adams', 'See you at 5');

      expect(mockSendDesktopMessage).toHaveBeenCalledWith('5551234567', 'See you at 5');
      expect(mockSendWhatsappAuto).not.toHaveBeenCalled();
    });
  });
});
