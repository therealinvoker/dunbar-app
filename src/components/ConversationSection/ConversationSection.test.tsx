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
  buildConversationSegments,
  ConversationSection,
  conversationDeepLinkUrl,
  conversationScrollbarCss,
  CONVERSATION_SCROLL_ID,
  dayHeaderLabel,
  foldReactions,
  formatMessageTime,
  formatReactionText,
  linkifyParts,
  reactionMatchesTarget,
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

// Inline image-attachment elements, identified by an `image` a11y role AND a bitmap `source.uri`
// (which distinguishes them from the vector BrandLogo source badges, also role="image").
const attachmentImages = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.type === 'string' &&
      n.props.accessibilityRole === 'image' &&
      !!n.props.source &&
      typeof n.props.source.uri === 'string',
  );

// The pressable "link" rows, identified by their link a11y role + press handler.
const linkRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'link' && typeof n.props.onPress === 'function',
  );

// The pressable group-accordion headers, identified by their button role + "group conversation" label.
const groupHeaders = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      / group conversation,/.test(String(n.props.accessibilityLabel)),
  );

// The compose bar's multiline message input (native <textarea>), by its "Message" a11y label.
const composeInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) =>
      typeof n.type === 'string' &&
      n.props.accessibilityLabel === 'Message' &&
      typeof n.props.onChangeText === 'function',
  );

// The compose bar's Send button (a Bento/native Pressable → invoke onPress directly in tests).
const sendButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Send',
  );

// The inline Messages/WhatsApp channel-toggle options, in render order.
const channelButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      /^Send via /.test(String(n.props.accessibilityLabel)),
  );

// Every emoji-only fallback reaction bubble, by its "… reaction: reacted …" accessibility label.
const reactionOnlyLabels = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll(
      (n) =>
        typeof n.type === 'string' &&
        typeof n.props.accessibilityLabel === 'string' &&
        / reaction(?: from you)?: reacted /.test(n.props.accessibilityLabel),
    )
    .map((n) => n.props.accessibilityLabel as string);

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

  it('should map each iMessage tapback verb to its emoji, keeping the quoted context', () => {
    const loved = formatReactionText('Loved “Will call you right back”');
    const liked = formatReactionText('Liked “Will call you right back ”');
    const disliked = formatReactionText('Disliked “nope”');
    const laughed = formatReactionText('Laughed at “so funny”');
    const emphasized = formatReactionText('Emphasized “important”');
    const questioned = formatReactionText('Questioned “really?”');

    expect(loved).toEqual({ emoji: '❤️', quoted: 'Will call you right back' });
    expect(liked).toEqual({ emoji: '👍', quoted: 'Will call you right back' });
    expect(disliked).toEqual({ emoji: '👎', quoted: 'nope' });
    expect(laughed).toEqual({ emoji: '😂', quoted: 'so funny' });
    expect(emphasized).toEqual({ emoji: '‼️', quoted: 'important' });
    expect(questioned).toEqual({ emoji: '❓', quoted: 'really?' });
  });

  it('should parse straight-quote tapbacks and custom emoji reactions', () => {
    const straight = formatReactionText('Liked "dinner at 7"');
    const custom = formatReactionText('Reacted 🎉 to “we got it!”');

    expect(straight).toEqual({ emoji: '👍', quoted: 'dinner at 7' });
    expect(custom).toEqual({ emoji: '🎉', quoted: 'we got it!' });
  });

  it('should parse a Spanish arbitrary-emoji tapback ("Reaccionó con <emoji> a …")', () => {
    const spanish = formatReactionText('Reaccionó con 😂 a “I\'ll cancel the photographer”');
    const spanishStraight = formatReactionText('Reaccionó con 🎉 a "we got it!"');

    expect(spanish).toEqual({ emoji: '😂', quoted: "I'll cancel the photographer" });
    expect(spanishStraight).toEqual({ emoji: '🎉', quoted: 'we got it!' });
  });

  it('should surface a removed tapback as its mapped emoji', () => {
    const removedLike = formatReactionText('Removed a like from “see you soon”');
    const removedHeart = formatReactionText('Removed a heart from “miss you”');
    const removedExclaim = formatReactionText('Removed an exclamation from “wow”');

    expect(removedLike).toEqual({ emoji: '👍', quoted: 'see you soon' });
    expect(removedHeart).toEqual({ emoji: '❤️', quoted: 'miss you' });
    expect(removedExclaim).toEqual({ emoji: '‼️', quoted: 'wow' });
  });

  it('should NOT misdetect a normal message that merely mentions a reaction verb', () => {
    const mentionsLiked = formatReactionText('I really Liked that movie');
    const noQuote = formatReactionText('Loved it');
    const plain = formatReactionText('Will call you right back');
    const reactedNoQuote = formatReactionText('Reacted well to the news');

    expect(mentionsLiked).toBeNull();
    expect(noQuote).toBeNull();
    expect(plain).toBeNull();
    expect(reactedNoQuote).toBeNull();
  });

  it('should deep-link a 1:1 row to the person conversation, else fall back to null', () => {
    const messages = conversationDeepLinkUrl('messages', '+1 (555) 123-4567');
    const messagesEmail = conversationDeepLinkUrl('messages', 'ada@example.com');
    const whatsapp = conversationDeepLinkUrl('whatsapp', '+1 (555) 123-4567');
    const whatsappEmail = conversationDeepLinkUrl('whatsapp', 'ada@example.com');
    const blank = conversationDeepLinkUrl('messages', '   ');

    expect(messages).toBe('imessage:+1 (555) 123-4567');
    expect(messagesEmail).toBe('imessage:ada@example.com');
    expect(whatsapp).toBe('whatsapp://send?phone=15551234567');
    expect(whatsappEmail).toBeNull();
    expect(blank).toBeNull();
  });

  it('should match a reaction quote to its target exactly or via an ellipsized prefix', () => {
    const exact = reactionMatchesTarget('Will call you right back', 'Will call you right back');
    const truncated = reactionMatchesTarget('Will call you right ba…', 'Will call you right back');
    const truncatedDots = reactionMatchesTarget('Will call you right ba...', 'Will call you right back');
    const noMatch = reactionMatchesTarget('totally different', 'Will call you right back');
    const empty = reactionMatchesTarget(undefined, 'Will call you right back');

    expect(exact).toBe(true);
    expect(truncated).toBe(true);
    expect(truncatedDots).toBe(true);
    expect(noMatch).toBe(false);
    expect(empty).toBe(false);
  });

  it('should fold a reaction onto its target message and drop the reaction row', () => {
    const items = [
      item({ id: 'messages:1', text: 'Will call you right back', macSeconds: 1000 }),
      item({ id: 'messages:2', text: 'Liked “Will call you right back”', isFromMe: true, macSeconds: 1100 }),
    ];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].item.id).toBe('messages:1');
    expect(folded[0].reactions).toEqual(['👍']);
    expect(folded[0].reactionOnly).toBeFalsy();
  });

  it('should overlay a Spanish arbitrary-emoji reaction onto its target and drop the row', () => {
    const items = [
      item({ id: 'messages:1', text: "I'll cancel the photographer", macSeconds: 1000 }),
      item({
        id: 'messages:2',
        text: 'Reaccionó con 😂 a “I\'ll cancel the photographer”',
        macSeconds: 1100,
      }),
    ];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].item.id).toBe('messages:1');
    expect(folded[0].reactions).toEqual(['😂']);
    expect(folded[0].reactionOnly).toBeFalsy();
  });

  it('should fold a reaction whose quoted text is an ellipsized prefix of the target', () => {
    const items = [
      item({ id: 'messages:1', text: 'Will call you right back in five minutes', macSeconds: 1000 }),
      item({ id: 'messages:2', text: 'Liked “Will call you right back in fi…”', isFromMe: true, macSeconds: 1100 }),
    ];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].item.id).toBe('messages:1');
    expect(folded[0].reactions).toEqual(['👍']);
  });

  it('should stack multiple distinct reactions on one message and dedupe repeats', () => {
    const items = [
      item({ id: 'messages:1', text: 'dinner at 7', macSeconds: 1000 }),
      item({ id: 'messages:2', text: 'Liked “dinner at 7”', isFromMe: true, macSeconds: 1100 }),
      item({ id: 'messages:3', text: 'Loved “dinner at 7”', isFromMe: true, macSeconds: 1200 }),
      item({ id: 'messages:4', text: 'Liked “dinner at 7”', isFromMe: true, macSeconds: 1300 }),
    ];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].reactions).toEqual(['👍', '❤️']);
  });

  it('should keep an unmatchable reaction as an emoji-only fallback row', () => {
    const items = [item({ id: 'messages:2', text: 'Liked “a message not loaded”', isFromMe: true, macSeconds: 1100 })];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].reactionOnly).toBe(true);
    expect(folded[0].reactions).toEqual(['👍']);
    expect(folded[0].item.id).toBe('messages:2');
  });

  it('should leave a normal message untouched with no reactions', () => {
    const items = [item({ id: 'messages:1', text: 'hello there' })];

    const folded = foldReactions(items);

    expect(folded).toHaveLength(1);
    expect(folded[0].reactions).toEqual([]);
    expect(folded[0].reactionOnly).toBeFalsy();
  });

  it('should wrap a consecutive group-thread run into one collapsible segment, keyed by thread', () => {
    const now = new Date('2026-03-14T23:00:00Z').getTime();
    const items = [
      item({ id: 'messages:1', text: 'coffee?', macSeconds: 1 }),
      item({ id: 'messages:2', text: 'who is driving?', macSeconds: 2, isGroup: true, chatId: 200, chatName: 'Weekend Trip', senderName: 'Bob' }),
      item({ id: 'messages:3', text: 'me!', macSeconds: 3, isGroup: true, chatId: 200, chatName: 'Weekend Trip', senderName: 'Cara' }),
      item({ id: 'messages:4', text: 'see you', macSeconds: 4 }),
    ];

    const segments = buildConversationSegments(buildConversationRows(items, now));

    // loose(day + 1:1) · group(the two Weekend Trip messages) · loose(trailing 1:1).
    expect(segments.map((s) => s.kind)).toEqual(['loose', 'group', 'loose']);
    const group = segments[1];
    expect(group.kind).toBe('group');
    if (group.kind === 'group') {
      expect(group.groupKey).toBe('messages:200');
      expect(group.groupName).toBe('Weekend Trip');
      expect(group.rows.map((r) => r.item.id)).toEqual(['messages:2', 'messages:3']);
    }
  });

  it('should split two different adjacent group threads into separate segments', () => {
    const now = new Date('2026-03-14T23:00:00Z').getTime();
    const items = [
      item({ id: 'messages:2', macSeconds: 2, isGroup: true, chatId: 200, chatName: 'Weekend Trip' }),
      item({ id: 'messages:3', macSeconds: 3, isGroup: true, chatId: 300, chatName: 'Book Club' }),
    ];

    const segments = buildConversationSegments(buildConversationRows(items, now));

    // The shared leading day row is loose; each distinct thread is its own collapsible group.
    const groups = segments.filter((s) => s.kind === 'group');
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => (g.kind === 'group' ? g.groupKey : ''))).toEqual([
      'messages:200',
      'messages:300',
    ]);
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

    // Groups start collapsed, so expand the Weekend Trip thread to reveal its message row.
    const groupHeader = groupHeaders(tree)[0];
    act(() => groupHeader.props.onPress());

    const labels = bubbleLabels(tree);

    // The group row is attributed to its sender + group; the 1:1 row keeps its plain label.
    expect(labels[0]).toContain('Messages message: coffee?');
    expect(labels[1]).toBe('Messages group Weekend Trip message from Bob: who is driving?');
    // The sender · group header is visible in the rendered row.
    expect(hasText(tree, 'Bob · Weekend Trip')).toBe(true);
  });

  it('should wrap a group conversation in a collapsible header that is collapsed by default', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'messages:12',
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

    const headers = groupHeaders(tree);
    const bubbles = bubbleLabels(tree);

    // A single accordion header for the thread, COLLAPSED by default (its message is hidden until the
    // user expands it), while the header itself stays visible.
    expect(headers).toHaveLength(1);
    expect(headers[0].props.accessibilityLabel).toBe(
      'Weekend Trip group conversation, 1 message. Expand',
    );
    expect(headers[0].props.accessibilityState).toEqual({ expanded: false });
    expect(bubbles).toEqual([]);
  });

  it('should expand a collapsed group when its header is tapped, then collapse again', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'messages:12',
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

    // Collapsed by default: the group's message is hidden.
    expect(bubbleLabels(tree)).toEqual([]);

    // Tapping the header expands the group and reveals its message.
    const header = groupHeaders(tree)[0];
    act(() => header.props.onPress());

    const afterExpand = bubbleLabels(tree);
    const expandedHeader = groupHeaders(tree)[0];

    expect(afterExpand).toEqual(['Messages group Weekend Trip message from Bob: who is driving?']);
    expect(expandedHeader.props.accessibilityState).toEqual({ expanded: true });

    // Tapping again collapses it back (message hidden once more).
    act(() => expandedHeader.props.onPress());

    expect(bubbleLabels(tree)).toEqual([]);
  });

  it('should expand each group independently, leaving other groups collapsed', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:12', text: 'who is driving?', macSeconds: 1000, date: '2026-03-14T17:00:00Z', isGroup: true, chatId: 200, chatName: 'Weekend Trip', senderName: 'Bob' }),
          item({ id: 'messages:13', text: 'dinner tonight?', macSeconds: 1100, date: '2026-03-14T17:05:00Z', isGroup: true, chatId: 300, chatName: 'Book Club', senderName: 'Cara' }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    // Both groups start collapsed, so neither message renders.
    expect(bubbleLabels(tree)).toEqual([]);

    // Expand only Weekend Trip: its message shows; Book Club stays collapsed.
    const weekendHeader = groupHeaders(tree).find((h) =>
      /Weekend Trip/.test(String(h.props.accessibilityLabel)),
    )!;
    act(() => weekendHeader.props.onPress());

    const afterExpand = bubbleLabels(tree);
    const bookClubHeader = groupHeaders(tree).find((h) =>
      /Book Club/.test(String(h.props.accessibilityLabel)),
    )!;

    expect(afterExpand).toEqual(['Messages group Weekend Trip message from Bob: who is driving?']);
    expect(bookClubHeader.props.accessibilityState).toEqual({ expanded: false });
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

    // Expand the collapsed group first so its message row (the pressable link) is rendered.
    act(() => groupHeaders(tree)[0].props.onPress());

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

    // Expand the collapsed group first so its message row (the pressable link) is rendered.
    act(() => groupHeaders(tree)[0].props.onPress());

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open in Messages');
    expect(Linking.openURL).toHaveBeenCalledWith('imessage://');
  });

  it('should deep-link a 1:1 Messages row to the person conversation via their handle', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:50', source: 'messages', text: 'just the two of us' })] }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open conversation in Messages');
    expect(Linking.openURL).toHaveBeenCalledWith('imessage:+15551234567');
  });

  it('should deep-link a 1:1 WhatsApp row to the person chat via their phone', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [item({ id: 'whatsapp:60', source: 'whatsapp', text: 'just the two of us' })],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+1 (555) 123-4567" fetchThread={fetchThread} />,
    );

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open conversation in WhatsApp');
    expect(Linking.openURL).toHaveBeenCalledWith('whatsapp://send?phone=15551234567');
  });

  it('should fall back to opening the app for a 1:1 row when no usable handle is present', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:70', source: 'messages', text: 'just the two of us' })] }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const link = linkRows(tree)[0];
    act(() => link.props.onPress());

    expect(link.props.accessibilityLabel).toBe('Open in Messages');
    expect(Linking.openURL).toHaveBeenCalledWith('imessage://');
  });

  it('should fold a tapback onto its target message as a badge with no separate requote row', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:80', text: 'Will call you right back', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({
            id: 'messages:81',
            text: 'Liked “Will call you right back ”',
            isFromMe: true,
            macSeconds: 1100,
            date: '2026-03-14T17:05:00Z',
          }),
        ],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    // The reaction folds into the target: one message bubble, badged with the emoji, and the verbose
    // requote ("👍 “Will call you right back”") is gone.
    expect(labels).toHaveLength(1);
    expect(labels[0]).toBe('Messages message: Will call you right back · reactions: 👍');
    expect(hasText(tree, '👍')).toBe(true);
    expect(hasText(tree, '“Will call you right back”')).toBe(false);
  });

  it('should fold a tapback whose quoted text is an ellipsized prefix of the target', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:82', text: 'Will call you right back in five minutes', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({
            id: 'messages:83',
            text: 'Loved “Will call you right back in fi…”',
            isFromMe: true,
            macSeconds: 1100,
            date: '2026-03-14T17:05:00Z',
          }),
        ],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    expect(labels).toHaveLength(1);
    expect(labels[0]).toBe('Messages message: Will call you right back in five minutes · reactions: ❤️');
    expect(hasText(tree, '❤️')).toBe(true);
  });

  it('should stack multiple tapbacks as one badge on the target message', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:84', text: 'dinner at 7', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
          item({ id: 'messages:85', text: 'Liked “dinner at 7”', isFromMe: true, macSeconds: 1100, date: '2026-03-14T17:05:00Z' }),
          item({ id: 'messages:86', text: 'Loved “dinner at 7”', isFromMe: true, macSeconds: 1200, date: '2026-03-14T17:06:00Z' }),
        ],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    expect(labels).toHaveLength(1);
    expect(labels[0]).toBe('Messages message: dinner at 7 · reactions: 👍 ❤️');
    expect(hasText(tree, '👍 ❤️')).toBe(true);
  });

  it('should render an unmatchable tapback as an emoji-only row (never a requote)', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [item({ id: 'messages:87', text: 'Liked “a message not loaded”', isFromMe: true })],
      }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const messageLabels = bubbleLabels(tree);
    const reactionLabels = reactionOnlyLabels(tree);

    // No message bubble (nothing to attach to) — just a minimal emoji-only reaction row, no requote.
    expect(messageLabels).toHaveLength(0);
    expect(reactionLabels).toEqual(['Messages reaction from you: reacted 👍']);
    expect(hasText(tree, '👍')).toBe(true);
    expect(hasText(tree, 'a message not loaded')).toBe(false);
  });

  it('should leave a normal message with no reactions unbadged', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:88', text: 'just a normal message' })] }),
    );
    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const labels = bubbleLabels(tree);

    expect(labels).toHaveLength(1);
    expect(labels[0]).toBe('Messages message: just a normal message');
    expect(labels[0]).not.toContain('reactions:');
  });

  it('should render an image attachment inline as an image element with its alt text', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'messages:90',
            text: 'check this out',
            attachments: [{ url: 'data:image/png;base64,AAAA', alt: 'A sunset over the water' }],
          }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const imageEls = attachmentImages(tree);

    // The attachment renders as an inline image element sourced from the attachment url, with its
    // alt text exposed to assistive tech.
    expect(imageEls).toHaveLength(1);
    expect(imageEls[0].props.source).toEqual({ uri: 'data:image/png;base64,AAAA' });
    expect(imageEls[0].props.accessibilityLabel).toBe('A sunset over the water');
    // The message text is still rendered alongside the image.
    expect(hasText(tree, 'check this out')).toBe(true);
  });

  it('should fall back to a generic alt label when an image attachment has no alt', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [item({ id: 'messages:91', text: '', attachments: [{ url: 'file:///tmp/pic.jpg' }] })],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const imageEls = attachmentImages(tree);

    expect(imageEls).toHaveLength(1);
    expect(imageEls[0].props.accessibilityLabel).toBe('Photo attachment');
  });

  it('should render a text-only message with its text and NO image element', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:92', text: 'just words, no photo' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const imageEls = attachmentImages(tree);

    expect(imageEls).toHaveLength(0);
    expect(hasText(tree, 'just words, no photo')).toBe(true);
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

  // LinkedIn is NOT a conversation surface: its messages are ordinary touchpoints in the person
  // card's timeline, and the profile link lives on that card's LinkedIn contact row. This section
  // must stay silent about it.
  it('should never render a LinkedIn surface of its own', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'hi' })] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'LinkedIn')).toBe(false);
  });
});

describe('ConversationSection compose bar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  // Type into the native input then invoke Send, flushing the async send in an act() so state commits.
  async function typeAndSend(tree: TestRenderer.ReactTestRenderer, text: string): Promise<void> {
    await act(async () => {
      composeInput(tree).props.onChangeText(text);
    });
    await act(async () => {
      await sendButton(tree).props.onPress();
    });
  }

  it('should not render a compose bar without a handle or phone to address', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Message')).toHaveLength(0);
  });

  it('should label the compose input and Send button for assistive tech', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );

    expect(composeInput(tree).props.accessibilityLabel).toBe('Message');
    expect(sendButton(tree).props.accessibilityLabel).toBe('Send');
  });

  it('should disable Send for empty or whitespace-only input, enabling it once there is content', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );

    expect(sendButton(tree).props.accessibilityState).toEqual({ disabled: true });

    await act(async () => {
      composeInput(tree).props.onChangeText('   ');
    });

    expect(sendButton(tree).props.accessibilityState).toEqual({ disabled: true });

    await act(async () => {
      composeInput(tree).props.onChangeText('hi');
    });

    expect(sendButton(tree).props.accessibilityState).toEqual({ disabled: false });
  });

  it('should send directly, clear the input, log a touchpoint, and reflect the sent message', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'earlier' })] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={logTouchpoint}
      />,
    );

    await typeAndSend(tree, 'See you at 5');

    expect(sendMessage).toHaveBeenCalledWith('+15551234567', 'See you at 5');
    expect(logTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(composeInput(tree).props.value).toBe('');
    expect(bubbleLabels(tree).some((l) => l.includes('message from you: See you at 5'))).toBe(true);
    expect(hasText(tree, 'Sent ✓')).toBe(true);
  });

  it('should fall back to copy-and-open on a permission denial, keep the text, and hint one-tap send', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));
    const sendMessage = jest.fn(async () => ({ ok: false, code: 'denied', needsAutomationPermission: true }));
    const openComposer = jest.fn(async () => true);
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        openComposer={openComposer}
        logTouchpoint={logTouchpoint}
      />,
    );

    await typeAndSend(tree, 'Prefilled body');

    expect(openComposer).toHaveBeenCalledWith('+15551234567', 'Prefilled body');
    expect(composeInput(tree).props.value).toBe('Prefilled body');
    expect(logTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(hasText(tree, 'Enable one-tap send')).toBe(true);
  });

  it('should fall back to copy-and-open when the send bridge is unsupported, with no permission hint', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));
    const sendMessage = jest.fn(async () => ({ ok: false, code: 'unsupported' }));
    const openComposer = jest.fn(async () => true);
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        openComposer={openComposer}
        logTouchpoint={logTouchpoint}
      />,
    );

    await typeAndSend(tree, 'Prefilled body');

    expect(openComposer).toHaveBeenCalledWith('+15551234567', 'Prefilled body');
    expect(hasText(tree, 'Enable one-tap send')).toBe(false);
  });

  it('should prefill WhatsApp with the encoded body and log a touchpoint on launch', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+1 (555) 123-4567"
        phone="+1 (555) 123-4567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={logTouchpoint}
      />,
    );

    await typeAndSend(tree, 'Hi there');

    expect(Linking.openURL).toHaveBeenCalledWith('whatsapp://send?phone=15551234567&text=Hi%20there');
    expect(logTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(composeInput(tree).props.value).toBe('');
  });

  it('should route to Messages (never WhatsApp) when WhatsApp is unavailable, even if preferred', async () => {
    const fetchThread = jest.fn(async () => makeResult({ whatsappAvailable: false, items: [] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={logTouchpoint}
      />,
    );

    await typeAndSend(tree, 'Hello');

    expect(sendMessage).toHaveBeenCalledWith('+15551234567', 'Hello');
    expect(Linking.openURL).not.toHaveBeenCalledWith(expect.stringContaining('whatsapp://send'));
  });

  it('should show a Messages/WhatsApp toggle when both are viable and unresolved, persisting + routing a pick', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const setChannel = jest.fn();
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        setChannel={setChannel}
        logTouchpoint={logTouchpoint}
      />,
    );

    const options = channelButtons(tree);

    expect(options.map((o) => o.props.accessibilityLabel)).toEqual([
      'Send via Messages',
      'Send via WhatsApp',
    ]);

    const whatsapp = options.find((o) => o.props.accessibilityLabel === 'Send via WhatsApp')!;
    act(() => whatsapp.props.onPress());

    expect(setChannel).toHaveBeenCalledWith('p1', 'whatsapp');

    await typeAndSend(tree, 'Hello');

    expect(Linking.openURL).toHaveBeenCalledWith('whatsapp://send?phone=15551234567&text=Hello');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

// A URL rendered INSIDE a message bubble (distinct from the bubble row itself, which is also a "link"
// but opens the conversation in Messages/WhatsApp). Identified by its "Open link …" label.
const messageLinks = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      // Host elements only: a nested Text matches as both its composite and its host node.
      typeof n.type === 'string' &&
      n.props.accessibilityRole === 'link' &&
      typeof n.props.onPress === 'function' &&
      /^Open link /.test(String(n.props.accessibilityLabel)),
  );

describe('linkifyParts', () => {
  it('should return a single plain run for a message with no URL', () => {
    expect(linkifyParts('just words, no link')).toEqual([{ text: 'just words, no link' }]);
    expect(linkifyParts('')).toEqual([]);
  });

  it('should split a URL out of the surrounding prose', () => {
    expect(linkifyParts('look at https://example.com/piece today')).toEqual([
      { text: 'look at ' },
      { text: 'https://example.com/piece', url: 'https://example.com/piece' },
      { text: ' today' },
    ]);
  });

  it('should linkify a bare www host, opening it over https', () => {
    expect(linkifyParts('www.example.com')).toEqual([
      { text: 'www.example.com', url: 'https://www.example.com' },
    ]);
  });

  it('should leave sentence punctuation out of the link', () => {
    // The trailing full stop ends the sentence, not the URL.
    expect(linkifyParts('read https://example.com/a.')).toEqual([
      { text: 'read ' },
      { text: 'https://example.com/a', url: 'https://example.com/a' },
      { text: '.' },
    ]);
    // A closing paren the sender wrote around the link is prose too.
    expect(linkifyParts('(https://example.com/b)')).toEqual([
      { text: '(' },
      { text: 'https://example.com/b', url: 'https://example.com/b' },
      { text: ')' },
    ]);
    // ...but a paren the URL itself opened belongs to the URL.
    const wiki = 'https://en.wikipedia.org/wiki/Bass_(fish)';
    expect(linkifyParts(wiki)).toEqual([{ text: wiki, url: wiki }]);
  });

  it('should handle several URLs in one message', () => {
    const parts = linkifyParts('https://a.com and https://b.com');
    expect(parts.filter((p) => p.url).map((p) => p.url)).toEqual(['https://a.com', 'https://b.com']);
    // A fresh matcher per call: a second call must behave identically (no leaked regex lastIndex).
    expect(linkifyParts('https://a.com and https://b.com')).toEqual(parts);
  });

  it('should not treat a bare domain or an email address as a link', () => {
    expect(linkifyParts('example.com is nice')).toEqual([{ text: 'example.com is nice' }]);
    expect(linkifyParts('mail me at a@b.com')).toEqual([{ text: 'mail me at a@b.com' }]);
  });
});

describe('ConversationSection message links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  it('should render a URL in a message as a clickable link that opens externally', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:200', text: 'this one https://example.com/piece' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const links = messageLinks(tree);
    expect(links).toHaveLength(1);

    act(() => links[0].props.onPress({ stopPropagation: () => {} }));

    expect(Linking.openURL).toHaveBeenCalledWith('https://example.com/piece');
  });

  it('should NOT also trigger the row press (open Messages) when a link is tapped', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:201', text: 'see https://example.com' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );

    const stopPropagation = jest.fn();
    act(() => messageLinks(tree)[0].props.onPress({ stopPropagation }));

    // The link stops the event so the surrounding row's "open the conversation" press never fires.
    expect(stopPropagation).toHaveBeenCalled();
    expect(Linking.openURL).toHaveBeenCalledTimes(1);
    expect(Linking.openURL).toHaveBeenCalledWith('https://example.com');
    expect(Linking.openURL).not.toHaveBeenCalledWith('imessage:+15551234567');
  });

  it('should still open the conversation when the bubble row itself is pressed', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:202', text: 'see https://example.com' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );

    // The row is the OUTER link (the nested URL link is excluded by its "Open link …" label).
    const row = linkRows(tree).find((n) => /^Open conversation in /.test(String(n.props.accessibilityLabel)));
    act(() => row?.props.onPress());

    expect(Linking.openURL).toHaveBeenCalledWith('imessage:+15551234567');
  });

  it('should render no in-bubble link for a message without a URL', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ id: 'messages:203', text: 'no links here at all' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    expect(messageLinks(tree)).toHaveLength(0);
    expect(hasText(tree, 'no links here at all')).toBe(true);
  });

  it('should size an attachment to its intrinsic aspect ratio when the bridge reports dimensions', async () => {
    // A wide ~1200x630 link-preview image must NOT fall back to the fixed-height thumbnail frame.
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({
            id: 'messages:204',
            text: 'https://example.com/piece',
            attachments: [{ url: 'data:image/jpeg;base64,AAAA', width: 1200, height: 630 }],
          }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    const img = attachmentImages(tree)[0];
    const flat = [img.props.style].flat(Infinity).filter(Boolean) as Record<string, unknown>[];
    const merged = Object.assign({}, ...flat) as { aspectRatio?: number; height?: number };

    expect(merged.aspectRatio).toBeCloseTo(1200 / 630);
    expect(merged.height).toBeUndefined();
  });
});

// A friend sharing a contact card used to render as an empty bubble: chat.db stores such a message
// with no text of its own, only the invisible U+FFFC marker where the attachment sits. The reader now
// strips that marker and passes the card through, so these cover the rendering half of the fix.
describe('shared contact cards', () => {
  it('renders a NAMED chip for a shared card instead of an empty bubble', async () => {
    const fetchThread = jest.fn().mockResolvedValue(
      makeResult({
        items: [item({ id: 'messages:50', text: '', contactCards: [{ name: 'Ethan Reid' }] })],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ryan" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'Ethan Reid')).toBe(true);
    expect(hasText(tree, 'Contact card')).toBe(true);
    // Initials stand in for the avatar Messages itself shows.
    expect(hasText(tree, 'ER')).toBe(true);
  });

  it('announces the shared person to assistive tech rather than an empty message', async () => {
    const fetchThread = jest.fn().mockResolvedValue(
      makeResult({
        items: [item({ id: 'messages:50', text: '', contactCards: [{ name: 'Ethan Reid' }] })],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ryan" fetchThread={fetchThread} />,
    );

    expect(bubbleLabels(tree)).toEqual(["Messages message: shared Ethan Reid's contact card"]);
  });

  it('keeps a caption sent alongside the card', async () => {
    const fetchThread = jest.fn().mockResolvedValue(
      makeResult({
        items: [
          item({ id: 'messages:51', text: "Here's his number", contactCards: [{ name: 'Ethan Reid' }] }),
        ],
      }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ryan" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'Ethan Reid')).toBe(true);
    expect(hasText(tree, "Here's his number")).toBe(true);
  });

  it('falls back to a generic label for a card transferred without a name', async () => {
    const fetchThread = jest.fn().mockResolvedValue(
      makeResult({ items: [item({ id: 'messages:52', text: '', contactCards: [{ name: '' }] })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ryan" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'Contact card')).toBe(true);
    expect(bubbleLabels(tree)).toEqual(['Messages message: shared a contact card']);
  });

  it('leaves ordinary messages untouched', async () => {
    const fetchThread = jest.fn().mockResolvedValue(
      makeResult({ items: [item({ id: 'messages:53', text: 'Did you find the bbq?' })] }),
    );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ryan" fetchThread={fetchThread} />,
    );

    expect(hasText(tree, 'Did you find the bbq?')).toBe(true);
    expect(hasText(tree, 'Contact card')).toBe(false);
  });
});
