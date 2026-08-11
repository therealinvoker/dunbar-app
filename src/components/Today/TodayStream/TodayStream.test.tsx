/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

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

// Desktop-shell + viewport gate for the two-pane (master/detail) layout. Both default
// to the single-pane path (no shell, phone-width) so every existing test keeps its
// navigate-on-press behaviour; the two-pane tests flip them on. `desktopRailInset`
// mirrors the real 188px rail so the width math matches production.
let mockIsDesktopShell = false;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktopShell,
  desktopRailInset: () => (mockIsDesktopShell ? 188 : 0),
  DESKTOP_RAIL_WIDTH: 188,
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
jest.mock('@/lib/messages-bridge', () => ({
  isMessagesThreadAvailable: () => mockThreadAvailable,
  getThread: () => Promise.resolve(mockThreadResult),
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
    mockReachOut.mockClear();
    mockAddTouchpoint.mockClear();
    mockSendDesktopMessage.mockClear().mockResolvedValue({ ok: true });
    mockOpenDesktopTextComposer.mockClear().mockResolvedValue(true);
    mockOpenText.mockClear().mockResolvedValue(true);
    mockIsWhatsappAutoSendAvailable.mockClear().mockReturnValue(false);
    mockSendWhatsappAuto.mockClear().mockResolvedValue({ ok: false, status: 'unsupported' });
    mockIsDesktopShell = false;
    mockWindowWidth = 390;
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

  it('should pin a birthday reminder to the top, above conversations and the caught-up marker', () => {
    const now = new Date();
    mockPeople = [
      makePerson('conv', 'Recent Friend'),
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
        lastContactDays: 120,
        lastContactAt: Date.now() - 120 * DAY_MS,
        rhythmProgress: 1,
      }),
    ];

    const tree = render();
    const markers = collectMarkers(tree);
    const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');
    const reconnectIndex = markers.findIndex((m) => m.type === 'reminder' && m.id === 'reconnect');

    expect(reconnectIndex).toBeGreaterThan(caughtUpIndex);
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
});
