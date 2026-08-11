/// <reference types="jest" />
import { Linking, StyleSheet } from 'react-native';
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
  onlyDirectMessages,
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

// The always-on Send channel hint (brand glyph beside Send), by its stable testID.
const sendChannelHint = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.testID === 'send-channel-hint');

// The brand-mark name (`imessage` | `whatsapp`) the hint's BrandLogo renders with.
const hintBrandName = (tree: TestRenderer.ReactTestRenderer): string =>
  sendChannelHint(tree).find(
    (n) => n.props.name === 'imessage' || n.props.name === 'whatsapp',
  ).props.name as string;

// The inline Messages/WhatsApp channel-toggle options, in render order.
const channelButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      /^Send via /.test(String(n.props.accessibilityLabel)),
  );

// The section's outer container View, by its "Conversations with <name>" accessibility label.
const sectionContainer = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Conversations with Ada',
  );

// The messages ScrollView, by the DOM id the component sets on it.
const scrollView = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.id === CONVERSATION_SCROLL_ID);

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

  it('should keep only 1:1 messages and drop every group-chat row', () => {
    const items = [
      item({ id: 'messages:1', text: 'just us' }),
      item({ id: 'messages:2', text: 'who is driving?', isGroup: true, chatId: 200, chatName: 'Weekend Trip', senderName: 'Bob' }),
      item({ id: 'whatsapp:3', source: 'whatsapp', text: 'see you' }),
    ];

    const direct = onlyDirectMessages(items);

    expect(direct.map((i) => i.id)).toEqual(['messages:1', 'whatsapp:3']);
    // Tolerates a missing/empty input.
    expect(onlyDirectMessages(undefined)).toEqual([]);
    expect(onlyDirectMessages([])).toEqual([]);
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

  it('should filter out group-chat messages, rendering only the 1:1 conversation', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({
        items: [
          item({ id: 'messages:10', text: 'just the two of us', macSeconds: 1000, date: '2026-03-14T17:00:00Z' }),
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

    // Only the direct 1:1 message renders; the group row — and its group header / sender / name —
    // is filtered out entirely, so no group surface appears in a person's conversation.
    expect(labels).toEqual(['Messages message: just the two of us']);
    expect(groupHeaders(tree)).toHaveLength(0);
    expect(hasText(tree, 'who is driving?')).toBe(false);
    expect(hasText(tree, 'Weekend Trip')).toBe(false);
    expect(hasText(tree, 'Bob')).toBe(false);
  });

  it('should page older instead of showing a false empty state when a whole page is group-only', async () => {
    // First page is entirely group messages (filtered to nothing) but more history remains; the
    // auto-pager pulls the OLDER page, which carries the 1:1 message — so no false "no messages".
    const fetchThread = jest.fn();
    fetchThread
      .mockResolvedValueOnce(
        makeResult({
          hasMore: true,
          nextCursor: 500,
          items: [
            item({ id: 'messages:12', text: 'group only', macSeconds: 900, isGroup: true, chatId: 200, chatName: 'Weekend Trip', senderName: 'Bob' }),
          ],
        }),
      )
      .mockResolvedValueOnce(
        makeResult({
          hasMore: false,
          nextCursor: null,
          items: [item({ id: 'messages:1', text: 'the direct one', macSeconds: 400 })],
        }),
      );

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );
    // Flush the auto-pager's older fetch + its state commit.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Two fetches: the first (group-only) page, then the older page threaded with the raw cursor.
    expect(fetchThread).toHaveBeenCalledTimes(2);
    expect(fetchThread).toHaveBeenLastCalledWith(expect.objectContaining({ beforeMacSeconds: 500 }));
    // The 1:1 message from the older page is what renders — never a false empty state.
    expect(bubbleLabels(tree)).toEqual(['Messages message: the direct one']);
    expect(hasText(tree, 'No conversation yet.')).toBe(false);
  });

  it('should fill the pane height and pin the compose in fillHeight mode, leaving the embedded default intact', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ id: 'messages:1', text: 'hi there' })] }));

    // PANE: fillHeight → the section container flexes to fill the pane and the messages ScrollView
    // flexes (no fixed max-height), so the compose bar pins to the bottom.
    const paneTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} fillHeight />,
    );
    expect(StyleSheet.flatten(sectionContainer(paneTree).props.style).flex).toBe(1);
    const paneScroll = StyleSheet.flatten(scrollView(paneTree).props.style);
    expect(paneScroll.flex).toBe(1);
    expect(paneScroll.maxHeight).toBeUndefined();
    expect(composeInput(paneTree).props.accessibilityLabel).toBe('Message');

    // EMBEDDED (default): NOT full-height — the section keeps its natural height and the list keeps
    // its bounded max-height, while the compose still renders.
    const embeddedTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );
    expect(StyleSheet.flatten(sectionContainer(embeddedTree).props.style).flex).toBeUndefined();
    expect(StyleSheet.flatten(scrollView(embeddedTree).props.style).maxHeight).toBe(340);
    expect(composeInput(embeddedTree).props.accessibilityLabel).toBe('Message');
  });

  it('should hide the "Conversations" eyebrow in pane (fillHeight) mode but keep it embedded', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ id: 'messages:1', text: 'hi' })] }));

    // PANE: the two-pane right pane owns its own header, so the redundant eyebrow is suppressed — but
    // the accessible section label stays on the container for screen readers.
    const paneTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} fillHeight />,
    );
    expect(hasText(paneTree, 'Conversations')).toBe(false);
    expect(sectionContainer(paneTree).props.accessibilityLabel).toBe('Conversations with Ada');

    // EMBEDDED (default): the eyebrow renders, since that surface has no other header.
    const embeddedTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );
    expect(hasText(embeddedTree, 'Conversations')).toBe(true);
  });

  it('should drop the card box behind the timeline in pane mode but keep it embedded', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ id: 'messages:1', text: 'hi' })] }));

    // PANE: full-bleed — the messages ScrollView has NO border/radius/backdrop box.
    const paneTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} fillHeight />,
    );
    const paneScroll = StyleSheet.flatten(scrollView(paneTree).props.style);
    expect(paneScroll.borderWidth).toBeUndefined();
    expect(paneScroll.borderRadius).toBeUndefined();
    expect(paneScroll.backgroundColor).toBeUndefined();

    // EMBEDDED (default): keeps its bordered/rounded card look on the `surface` backdrop.
    const embeddedTree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" handle="+15551234567" fetchThread={fetchThread} />,
    );
    const embeddedScroll = StyleSheet.flatten(scrollView(embeddedTree).props.style);
    expect(embeddedScroll.borderWidth).toBe(1);
    expect(embeddedScroll.borderRadius).toBeGreaterThan(0);
    expect(embeddedScroll.backgroundColor).toBeDefined();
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

  it('should render a pressable LinkedIn row that opens the profile and summarizes the touchpoints', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        fetchThread={fetchThread}
        linkedin={{ url: 'linkedin.com/in/ada', messageCount: 3, lastAt: Date.parse('2020-01-02T10:00:00Z') }}
      />,
    );

    const link = linkRows(tree).find((n) => /LinkedIn/.test(String(n.props.accessibilityLabel)));

    expect(link).toBeDefined();
    expect(hasText(tree, '3 messages')).toBe(true);
    act(() => link!.props.onPress());
    expect(Linking.openURL).toHaveBeenCalledWith('https://www.linkedin.com/in/ada');
  });

  it('should render the LinkedIn summary as static text (no link) when there is no stored URL', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        fetchThread={fetchThread}
        linkedin={{ url: null, messageCount: 2, lastAt: null }}
      />,
    );

    const linkedinLink = linkRows(tree).find((n) => /LinkedIn/.test(String(n.props.accessibilityLabel)));

    expect(linkedinLink).toBeUndefined();
    expect(hasText(tree, '2 messages')).toBe(true);
  });

  it('should NOT render a LinkedIn row when there is no URL and no LinkedIn touchpoints', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'hi' })] }));

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        fetchThread={fetchThread}
        linkedin={{ url: null, messageCount: 0, lastAt: null }}
      />,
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

  it('should send directly, clear the input, log a touchpoint, and reflect the sent message with no "Sent ✓" note', async () => {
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
    // The positive "Sent ✓" confirmation caption was removed — the sent bubble itself is the feedback.
    expect(hasText(tree, 'Sent ✓')).toBe(false);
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

  it('should show the Send channel hint as the Messages glyph when the channel resolves to Messages', async () => {
    // phone + preferredTextChannel="messages" → resolvedChannel is "messages" (toggle hidden), so the
    // always-on hint must still tell the user the send routes via Messages.
    const fetchThread = jest.fn(async () => makeResult({ items: [] }));

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+15551234567"
        phone="+15551234567"
        preferredTextChannel="messages"
        fetchThread={fetchThread}
      />,
    );

    // Resolved → no segmented toggle, but the hint still renders the Messages (imessage) glyph.
    expect(channelButtons(tree)).toHaveLength(0);
    expect(sendChannelHint(tree).props.accessibilityLabel).toBe('Sends via Messages');
    expect(hintBrandName(tree)).toBe('imessage');
  });

  it('should show the Send channel hint as the WhatsApp glyph when the channel resolves to WhatsApp', async () => {
    const fetchThread = jest.fn(async () => makeResult({ whatsappAvailable: true, items: [] }));

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        handle="+1 (555) 123-4567"
        phone="+1 (555) 123-4567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
      />,
    );

    expect(channelButtons(tree)).toHaveLength(0);
    expect(sendChannelHint(tree).props.accessibilityLabel).toBe('Sends via WhatsApp');
    expect(hintBrandName(tree)).toBe('whatsapp');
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
