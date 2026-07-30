/// <reference types="jest" />
import { Linking } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { DarkColors, LightColors } from '@/constants/theme';
import type { MessagesThreadResult, ThreadItem } from '@/lib/messages-bridge';

// The theme hook reaches through to the SQLite-backed db (via data/circles → data/db), which has no
// native binding under Jest. Stub it to the no-db path, exactly as the person-detail screen test does.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

import {
  buildConversationRows,
  ConversationSection,
  conversationScrollbarCss,
  CONVERSATION_SCROLL_ID,
  dayHeaderLabel,
  formatMessageTime,
  sourceAppUrl,
} from './ConversationSection';

// A minimal thread item factory.
const item = (over: Partial<ThreadItem> = {}): ThreadItem => ({
  id: 'messages:1',
  source: 'messages',
  messageRowId: 1,
  text: 'hello',
  isFromMe: false,
  macSeconds: 1000,
  date: '2026-03-14T17:00:00Z',
  ...over,
});

const makeResult = (over: Partial<MessagesThreadResult> = {}): MessagesThreadResult => ({
  available: true,
  items: [],
  nextCursor: null,
  hasMore: false,
  whatsappAvailable: true,
  focusId: null,
  ...over,
});

// Render + flush the component's async first fetch (a resolved Promise in the mount effect).
async function renderAsync(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  // A second flush lets the setState from the resolved fetch commit.
  await act(async () => {
    await Promise.resolve();
  });
  return tree;
}

const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
  tree.root.findAll((n) => n.children.some((ch) => typeof ch === 'string' && ch.includes(needle))).length > 0;

// Every rendered message bubble, in tree (render) order, identified by its accessibilityLabel.
const bubbleLabels = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll(
      (n) =>
        typeof n.type === 'string' &&
        typeof n.props.accessibilityLabel === 'string' &&
        / message(?: from [^:]+)?: /.test(n.props.accessibilityLabel),
    )
    .map((n) => n.props.accessibilityLabel as string);

const focusedBubbles = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityState?.selected === true);

// The pressable "link" rows (group rows only), identified by their link a11y role + press handler.
const linkRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'link' && typeof n.props.onPress === 'function',
  );

describe('ConversationSection pure helpers', () => {
  it('should label day separators as Today / Yesterday / a date', () => {
    const now = new Date('2026-03-14T20:00:00Z').getTime();

    const today = dayHeaderLabel('2026-03-14T10:00:00Z', now);
    const yesterday = dayHeaderLabel('2026-03-13T10:00:00Z', now);
    const older = dayHeaderLabel('2026-01-02T10:00:00Z', now);

    expect(today).toBe('Today');
    expect(yesterday).toBe('Yesterday');
    expect(older).not.toBe('Today');
    expect(older).not.toBe('Yesterday');
  });

  it('should insert a day-separator row whenever the calendar day changes', () => {
    const now = new Date('2026-03-14T23:00:00Z').getTime();
    const items = [
      item({ id: 'messages:1', date: '2026-03-13T10:00:00Z', macSeconds: 1 }),
      item({ id: 'messages:2', date: '2026-03-13T11:00:00Z', macSeconds: 2 }),
      item({ id: 'whatsapp:3', source: 'whatsapp', date: '2026-03-14T09:00:00Z', macSeconds: 3 }),
    ];

    const rows = buildConversationRows(items, now);

    // day(13) + msg1 + msg2 + day(14) + msg3 = 5 rows, two of them separators.
    const dayRows = rows.filter((r) => r.kind === 'day');
    const itemRows = rows.filter((r) => r.kind === 'item');

    expect(dayRows).toHaveLength(2);
    expect(itemRows.map((r) => (r.kind === 'item' ? r.item.id : ''))).toEqual([
      'messages:1',
      'messages:2',
      'whatsapp:3',
    ]);
  });

  it('should format a message time of day', () => {
    const label = formatMessageTime('2026-03-14T17:05:00Z');

    expect(label).toMatch(/\d/); // locale-dependent, but always carries a numeric time
  });

  it('should map each source to its app-open URL scheme', () => {
    const whatsapp = sourceAppUrl('whatsapp');
    const messages = sourceAppUrl('messages');

    expect(whatsapp).toBe('whatsapp://');
    expect(messages).toBe('imessage://');
  });

  it('should build themed-scrollbar CSS scoped to the conversation scroll id, following the palette', () => {
    const darkCss = conversationScrollbarCss(DarkColors);
    const lightCss = conversationScrollbarCss(LightColors);

    // Scoped by id, both layers present (standard scrollbar-color + WebKit pseudo-elements).
    expect(darkCss).toContain(`#${CONVERSATION_SCROLL_ID}::-webkit-scrollbar`);
    expect(darkCss).toContain('scrollbar-width: thin');
    // Token-driven, so the thumb color follows the active light/dark palette.
    expect(darkCss).toContain(`scrollbar-color: ${DarkColors.borderStrong} transparent`);
    expect(lightCss).toContain(`scrollbar-color: ${LightColors.borderStrong} transparent`);
  });
});

describe('ConversationSection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  it('should render merged Messages + WhatsApp items in date order with per-source badges', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:10', source: 'messages', text: 'coffee?', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({ id: 'whatsapp:20', source: 'whatsapp', text: 'running late', isFromMe: true, macSeconds: 1100, date: '2026-03-14T17:05:00Z' }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    // Both sources rendered, in the merged ascending order (Messages then WhatsApp).
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain('Messages message: coffee?');
    expect(labels[1]).toContain('WhatsApp message from you: running late');
  });

  it('should show a "Messages only" note when WhatsApp is unavailable', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        whatsappAvailable: false,
        items: [item({ id: 'messages:10', text: 'just messages here' })],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    expect(labels.every((l) => l.includes('Messages message'))).toBe(true);
    expect(hasText(tree, 'Showing Messages only.')).toBe(true);
  });

  it('should highlight the deep-linked focus message', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        focusId: 'messages:11',
        items: [
          item({ id: 'messages:10', text: 'earlier', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({ id: 'messages:11', text: 'the clicked one', macSeconds: 1100, date: '2026-03-14T17:05:00Z' }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        focus={{ chatId: 100, messageRowId: 11, macSeconds: 1100 }}
        fetchThread={fetchThread}
      />,
    );

    const focused = focusedBubbles(tree);

    // Exactly the clicked message is marked selected (highlighted).
    expect(focused).toHaveLength(1);
    expect(focused[0].props.accessibilityLabel).toContain('the clicked one');
    // The deep-link context is threaded into the fetch so the reader can zero in.
    expect(fetchThread).toHaveBeenCalledWith(
      expect.objectContaining({ personId: 'p1', chatId: 100, aroundMessageRowId: 11, aroundMacSeconds: 1100 }),
    );
  });

  it('should render a group message with its sender and group name', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:10', text: 'coffee?', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({
            id: 'messages:12',
            text: 'who is driving?',
            macSeconds: 1100,
            date: '2026-03-14T17:05:00Z',
            isGroup: true,
            chatId: 200,
            chatName: 'Weekend Trip',
            senderName: 'Bob',
          }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    // The group row is attributed to its sender + group; the 1:1 row keeps its plain label.
    expect(labels[0]).toContain('Messages message: coffee?');
    expect(labels[1]).toBe('Messages group Weekend Trip message from Bob: who is driving?');
    // The sender · group header is visible in the rendered row.
    expect(hasText(tree, 'Bob · Weekend Trip')).toBe(true);
  });

  it('should open the source app when a WhatsApp group row is pressed', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'whatsapp:30',
            source: 'whatsapp',
            text: 'who is driving?',
            isGroup: true,
            chatId: 200,
            chatName: 'Weekend Trip',
            senderName: 'Bob',
          }),
        ],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open in WhatsApp');
    expect(Linking.openURL).toHaveBeenCalledWith('whatsapp://');
  });

  it('should open Messages when a Messages group row is pressed', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'messages:40',
            source: 'messages',
            text: 'dinner tonight?',
            isGroup: true,
            chatId: 300,
            chatName: 'Book Club',
            senderName: 'Cara',
          }),
        ],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open in Messages');
    expect(Linking.openURL).toHaveBeenCalledWith('imessage://');
  });

  it('should not turn a 1:1 row into a link', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:50', text: 'just the two of us' })] }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const links = linkRows(tree);

    expect(links).toHaveLength(0);
  });

  it('should show an empty state when the person has no conversation', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'No conversation yet.')).toBe(true);
  });

  it('should title the section "Conversations" (plural)', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const heading = tree.root.find(
      (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Conversations with Ada',
    );

    expect(hasText(tree, 'Conversations')).toBe(true);
    expect(heading).toBeDefined();
  });
});
