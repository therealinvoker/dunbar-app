/// <reference types="jest" />
import type { ThreadItem } from '@/lib/messages-bridge';

import {
  addSentReaction,
  applySentReactions,
  MAX_STORED_REACTIONS,
  parseSentReactions,
  reactionsSettingKey,
  type SentReaction,
  serializeSentReactions,
  TAPBACK_EMOJI,
} from './message-reactions';

const SENT_AT = Date.parse('2026-03-14T17:00:00Z');

const item = (over: Partial<ThreadItem> = {}): ThreadItem => ({
  id: 'messages:1',
  source: 'messages',
  messageRowId: 1,
  text: 'hello',
  isFromMe: false,
  macSeconds: Math.floor(SENT_AT / 1000),
  date: new Date(SENT_AT).toISOString(),
  ...over,
});

/** A folded row, as `foldReactions` produces them. */
const folded = (over: Partial<ThreadItem> = {}, reactions: string[] = []) => ({
  item: item(over),
  reactions,
});

/** My outbound bare-emoji message — the echo of a reaction send. */
const echo = (emoji: string, atMs: number, id = 'messages:99') =>
  folded({ id, text: emoji, isFromMe: true, macSeconds: Math.floor(atMs / 1000) });

describe('TAPBACK_EMOJI', () => {
  it("should be the six iMessage tapbacks, in Apple's order", () => {
    expect(TAPBACK_EMOJI).toEqual(['❤️', '👍', '👎', '😂', '‼️', '❓']);
  });
});

describe('reactionsSettingKey', () => {
  it('should scope records per person so one friend’s reactions never land on another', () => {
    expect(reactionsSettingKey('p1')).not.toBe(reactionsSettingKey('p2'));
    expect(reactionsSettingKey('p1')).toContain('p1');
  });
});

describe('parseSentReactions', () => {
  it('should round-trip serialized records', () => {
    const list: SentReaction[] = [{ targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT }];

    expect(parseSentReactions(serializeSentReactions(list))).toEqual(list);
  });

  it('should return nothing for a missing, malformed, or non-array blob', () => {
    expect(parseSentReactions(undefined)).toEqual([]);
    expect(parseSentReactions(null)).toEqual([]);
    expect(parseSentReactions('')).toEqual([]);
    expect(parseSentReactions('{not json')).toEqual([]);
    expect(parseSentReactions('{"a":1}')).toEqual([]);
  });

  it('should drop individual records that are the wrong shape, keeping the good ones', () => {
    const raw = JSON.stringify([
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
      { targetItemId: '', emoji: '❤️', sentAtMs: SENT_AT },
      { targetItemId: 'messages:2', emoji: '', sentAtMs: SENT_AT },
      { targetItemId: 'messages:3', emoji: '👍' },
      { targetItemId: 'messages:4', emoji: '👍', sentAtMs: 'nope' },
      'garbage',
      null,
    ]);

    expect(parseSentReactions(raw)).toEqual([
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);
  });
});

describe('addSentReaction', () => {
  it('should append without mutating the input', () => {
    const list: SentReaction[] = [{ targetItemId: 'messages:1', emoji: '❤️', sentAtMs: 1 }];
    const next = addSentReaction(list, { targetItemId: 'messages:2', emoji: '👍', sentAtMs: 2 });

    expect(list).toHaveLength(1);
    expect(next.map((r) => r.emoji)).toEqual(['❤️', '👍']);
  });

  it('should KEEP a repeat of the same target+emoji, since each send has its own echo to hide', () => {
    const first: SentReaction = { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: 1 };
    const next = addSentReaction([first], { ...first, sentAtMs: 2 });

    expect(next).toHaveLength(2);
  });

  it('should cap the stored list, dropping the OLDEST records', () => {
    const many = Array.from({ length: MAX_STORED_REACTIONS }, (_, i) => ({
      targetItemId: `messages:${i}`,
      emoji: '👍',
      sentAtMs: i,
    }));

    const next = addSentReaction(many, { targetItemId: 'newest', emoji: '❤️', sentAtMs: 10_000 });

    expect(next).toHaveLength(MAX_STORED_REACTIONS);
    expect(next[next.length - 1].targetItemId).toBe('newest');
    expect(next.some((r) => r.targetItemId === 'messages:0')).toBe(false);
  });
});

describe('applySentReactions', () => {
  it('should return the thread untouched when there are no records', () => {
    const rows = [folded({ id: 'messages:1' })];

    expect(applySentReactions(rows, [])).toEqual(rows);
  });

  it('should fold the emoji onto the message it targeted', () => {
    const rows = [folded({ id: 'messages:1', text: 'big news' })];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out).toHaveLength(1);
    expect(out[0].reactions).toEqual(['❤️']);
  });

  it('should HIDE the echo message so the thread shows one tapback, not a stray emoji message', () => {
    const rows = [
      folded({ id: 'messages:1', text: 'big news' }),
      echo('❤️', SENT_AT + 2_000),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1']);
    expect(out[0].reactions).toEqual(['❤️']);
  });

  it('should not mutate the rows it was given', () => {
    const rows = [folded({ id: 'messages:1' })];

    applySentReactions(rows, [{ targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT }]);

    expect(rows[0].reactions).toEqual([]);
  });

  it('should never stack the same emoji twice on one message', () => {
    const rows = [folded({ id: 'messages:1' }, ['❤️'])];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out[0].reactions).toEqual(['❤️']);
  });

  it('should keep the emoji message VISIBLE when its target is not in the loaded window', () => {
    // The honesty guard: with no badge on screen to explain it, hiding the message would silently
    // swallow something the user really sent.
    const rows = [echo('❤️', SENT_AT + 2_000)];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:not-loaded', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:99']);
  });

  it('should leave an unrelated emoji message alone when it falls outside the send window', () => {
    const rows = [
      folded({ id: 'messages:1', text: 'big news' }),
      // A genuine "❤️" message sent an hour later — not this reaction's echo.
      echo('❤️', SENT_AT + 60 * 60_000),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1', 'messages:99']);
    expect(out[0].reactions).toEqual(['❤️']);
  });

  it('should tolerate a store timestamp slightly BEFORE our own clock reading', () => {
    const rows = [folded({ id: 'messages:1' }), echo('❤️', SENT_AT - 3_000)];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1']);
  });

  it('should not claim an INBOUND emoji message as the echo', () => {
    // Their "❤️" is a real message from them, and might even be their own reaction to us.
    const rows = [
      folded({ id: 'messages:1' }),
      folded({ id: 'messages:99', text: '❤️', isFromMe: false }),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1', 'messages:99']);
  });

  it('should not claim an emoji message that carries media as the echo', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      folded({
        id: 'messages:99',
        text: '❤️',
        isFromMe: true,
        attachments: [{ url: 'data:image/png;base64,AA', alt: 'Photo' }],
      }),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1', 'messages:99']);
  });

  it('should not claim a message that merely CONTAINS the emoji', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      folded({ id: 'messages:99', text: '❤️ love this', isFromMe: true }),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1', 'messages:99']);
  });

  it('should hide ONE echo per record when the same reaction was sent twice', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      echo('❤️', SENT_AT + 1_000, 'messages:98'),
      echo('❤️', SENT_AT + 2_000, 'messages:99'),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT + 1_500 },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1']);
    expect(out[0].reactions).toEqual(['❤️']);
  });

  it('should keep the second echo when only ONE reaction was recorded', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      echo('❤️', SENT_AT + 1_000, 'messages:98'),
      echo('❤️', SENT_AT + 2_000, 'messages:99'),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out).toHaveLength(2);
    expect(out[0].item.id).toBe('messages:1');
  });

  it('should fold several different emoji onto the same message', () => {
    const rows = [folded({ id: 'messages:1' })];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
      { targetItemId: 'messages:1', emoji: '👍', sentAtMs: SENT_AT + 1_000 },
    ]);

    expect(out[0].reactions).toEqual(['❤️', '👍']);
  });

  it('should never badge an emoji-only reaction row', () => {
    const rows = [{ item: item({ id: 'messages:1' }), reactions: ['👍'], reactionOnly: true }];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out[0].reactions).toEqual(['👍']);
  });

  it('should fall back to the ISO date when the store stamp is missing', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      {
        item: item({
          id: 'messages:99',
          text: '❤️',
          isFromMe: true,
          macSeconds: 0,
          date: new Date(SENT_AT + 2_000).toISOString(),
        }),
        reactions: [],
      },
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:1', emoji: '❤️', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1']);
  });

  it('should preserve the order and identity of the surviving rows', () => {
    const rows = [
      folded({ id: 'messages:1' }),
      folded({ id: 'messages:2' }),
      echo('👍', SENT_AT + 1_000),
      folded({ id: 'messages:3' }),
    ];

    const out = applySentReactions(rows, [
      { targetItemId: 'messages:2', emoji: '👍', sentAtMs: SENT_AT },
    ]);

    expect(out.map((f) => f.item.id)).toEqual(['messages:1', 'messages:2', 'messages:3']);
  });
});
