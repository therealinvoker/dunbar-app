/// <reference types="jest" />
import type { Person } from '@/data/types';

import {
  buildTodayStream,
  type StreamConversation,
  type StreamItem,
} from './build-stream';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

/** A minimal Person literal; only the fields the stream reads need to be real. */
function makePerson(id: string, extra: Partial<Person> = {}): Person {
  return {
    id,
    name: `Person ${id}`,
    initials: id.slice(0, 2).toUpperCase(),
    circle: 'friends',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    lastContactDays: 10,
    lastContactAt: NOW - 10 * DAY_MS,
    hasRealContact: true,
    rhythmProgress: 1,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
  } as unknown as Person;
}

/** A conversation shaped for the stream, defaulting to a recent last message. */
function makeConversation(
  personId: string,
  lastMessageAt: number,
  extra: Partial<StreamConversation> = {},
): StreamConversation {
  return {
    personId,
    name: `Person ${personId}`,
    initials: personId.slice(0, 2).toUpperCase(),
    lastMessageAt,
    ...extra,
  };
}

const EMPTY = { conversations: [], nudges: [], birthdays: [], reconnect: [] };

/** The person id carried by a stream item, or the item kind for markers. */
function idOf(item: StreamItem): string {
  if (item.kind === 'conversation') return item.conversation.personId;
  if (item.kind === 'birthday' || item.kind === 'nudge' || item.kind === 'updated') return item.person.id;
  return item.kind;
}

/** The ordered `kind`s of a stream, for asserting the coarse section order. */
function kindsOf(stream: StreamItem[]): string[] {
  return stream.map((item) => item.kind);
}

describe('buildTodayStream', () => {
  it('should render only the caught-up and end markers when every input is empty', () => {
    const stream = buildTodayStream(EMPTY, { now: NOW });

    expect(kindsOf(stream)).toEqual(['caughtUp', 'end']);
  });

  it('sorts a pinned conversation above a more-recent unpinned one, and lets a pin bypass the window', () => {
    const input = {
      ...EMPTY,
      conversations: [
        makeConversation('recent', NOW - 1 * DAY_MS),
        // Older than `recent` AND far outside the 7-day window — but pinned, so it survives and leads.
        makeConversation('pinned', NOW - 60 * DAY_MS, { pinned: true }),
      ],
    };

    const stream = buildTodayStream(input, { now: NOW, conversationWindowMs: 7 * DAY_MS });
    const convoIds = stream.filter((i) => i.kind === 'conversation').map(idOf);

    expect(convoIds).toEqual(['pinned', 'recent']);
  });

  it('should pin the reminders block (birthdays then nudges) to the TOP, above all conversations', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('bday')],
      nudges: [makePerson('nudge')],
      conversations: [
        makeConversation('conv-new', NOW - 1 * DAY_MS),
        makeConversation('conv-old', NOW - 2 * DAY_MS),
      ],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const order = stream
      .filter(
        (item) =>
          item.kind === 'conversation' || item.kind === 'birthday' || item.kind === 'nudge',
      )
      .map(idOf);

    // birthday → nudge → conversations (newest first) — reminders always lead.
    expect(order).toEqual(['bday', 'nudge', 'conv-new', 'conv-old']);
  });

  it('should order the conversations as a single tier, newest-first', () => {
    const conversations = [
      makeConversation('old', NOW - 5 * DAY_MS),
      makeConversation('newest', NOW - 1 * DAY_MS),
      makeConversation('mid', NOW - 3 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW });
    const conversationIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    expect(conversationIds).toEqual(['newest', 'mid', 'old']);
  });

  it('should place all conversations below the reminders block', () => {
    const input = {
      ...EMPTY,
      conversations: [
        makeConversation('newest', NOW - 1 * DAY_MS),
        makeConversation('older', NOW - 3 * DAY_MS),
      ],
      birthdays: [makePerson('bday')],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const order = stream
      .filter((item) => item.kind === 'conversation' || item.kind === 'birthday')
      .map(idOf);

    // The birthday reminder leads; both conversations follow, newest first.
    expect(order).toEqual(['bday', 'newest', 'older']);
  });

  it('should clear a birthday reminder once reached today, showing the person as a conversation instead', () => {
    const input = {
      ...EMPTY,
      // It's their birthday AND I already texted them this morning (outbound, today).
      birthdays: [makePerson('ryan')],
      conversations: [makeConversation('ryan', NOW - 1 * 60 * 60 * 1000, { fromMe: true })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    // No birthday reminder — it's handled; the thread shows as a conversation.
    expect(stream.find((item) => item.kind === 'birthday')).toBeUndefined();
    expect(stream.filter((item) => item.kind === 'conversation').map(idOf)).toEqual(['ryan']);
  });

  it('should KEEP a birthday reminder when today\'s latest message is inbound (not yet reached)', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('ryan')],
      // They messaged me today, but I haven't replied — the reminder must remain.
      conversations: [makeConversation('ryan', NOW - 1 * 60 * 60 * 1000, { fromMe: false })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    expect(stream.find((item) => item.kind === 'birthday')).toBeDefined();
    // And it is NOT duplicated as a conversation (birthday still claims it).
    expect(stream.filter((item) => item.kind === 'conversation')).toHaveLength(0);
  });

  it('should KEEP a birthday reminder when the only outbound message was on a prior day', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('ryan')],
      // Outbound, but yesterday — I haven't wished them on the actual day yet.
      conversations: [makeConversation('ryan', NOW - 1 * DAY_MS, { fromMe: true })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    expect(stream.find((item) => item.kind === 'birthday')).toBeDefined();
  });

  it('should clear a due nudge once reached today (same handled-reminder rule)', () => {
    const input = {
      ...EMPTY,
      nudges: [makePerson('due')],
      conversations: [makeConversation('due', NOW - 30 * 60 * 1000, { fromMe: true })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    expect(stream.find((item) => item.kind === 'nudge')).toBeUndefined();
    expect(stream.filter((item) => item.kind === 'conversation').map(idOf)).toEqual(['due']);
  });

  it('should clear a nudge on an INBOUND message today (they wrote last), showing the thread', () => {
    const input = {
      ...EMPTY,
      // Paul: a due nudge, but his (unsaved-then-restored) thread has an inbound message this morning.
      nudges: [makePerson('paul')],
      conversations: [makeConversation('paul', NOW - 90 * 60 * 1000, { fromMe: false })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    // No "It's been a while" nudge — an exchange today means it's a live conversation, not a reconnect.
    expect(stream.find((item) => item.kind === 'nudge')).toBeUndefined();
    expect(stream.filter((item) => item.kind === 'conversation').map(idOf)).toEqual(['paul']);
  });

  it('should KEEP a nudge when the only recent message was a prior day', () => {
    const input = {
      ...EMPTY,
      nudges: [makePerson('stale')],
      conversations: [makeConversation('stale', NOW - 2 * DAY_MS, { fromMe: false })],
    };

    const stream = buildTodayStream(input, { now: NOW });

    expect(stream.find((item) => item.kind === 'nudge')).toBeDefined();
  });

  it('should break equal-timestamp conversation ties by id for a stable order', () => {
    const conversations = [
      makeConversation('bravo', NOW - 2 * DAY_MS),
      makeConversation('alpha', NOW - 2 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW });
    const conversationIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    expect(conversationIds).toEqual(['alpha', 'bravo']);
  });

  it('should place all nudges in the reminders block in order, after any birthdays', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('b0')],
      nudges: [makePerson('n0'), makePerson('n1')],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const beforeCaughtUp = stream
      .slice(0, stream.findIndex((item) => item.kind === 'caughtUp'))
      .map(idOf);

    expect(beforeCaughtUp).toEqual(['b0', 'n0', 'n1']);
  });

  it('should render a person who is BOTH a nudge and a conversation once, as a nudge (reminders block)', () => {
    const input = {
      ...EMPTY,
      nudges: [makePerson('dual')],
      // The due nudge wins over the conversation row for the same person.
      conversations: [makeConversation('dual', NOW - 1 * DAY_MS)],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const dualItems = stream.filter((item) => idOf(item) === 'dual');

    expect(dualItems).toHaveLength(1);
    expect(dualItems[0].kind).toBe('nudge');
  });

  it('should render a birthday person who is also a nudge once, as a birthday', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('dual')],
      nudges: [makePerson('dual')],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const dualItems = stream.filter((item) => idOf(item) === 'dual');

    expect(dualItems).toHaveLength(1);
    expect(dualItems[0].kind).toBe('birthday');
  });

  it('should drop a reconnect person who already appears as a conversation', () => {
    const input = {
      ...EMPTY,
      conversations: [makeConversation('shared', NOW - 1 * DAY_MS)],
      reconnect: [makePerson('shared'), makePerson('fresh')],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const sharedItems = stream.filter((item) => idOf(item) === 'shared');
    const reconnectAfterCaughtUp = stream
      .slice(stream.findIndex((item) => item.kind === 'caughtUp') + 1)
      .filter((item) => item.kind === 'nudge')
      .map(idOf);

    expect(sharedItems).toHaveLength(1);
    expect(sharedItems[0].kind).toBe('conversation');
    expect(reconnectAfterCaughtUp).toEqual(['fresh']);
  });

  it('should place reconnect cards after the caught-up marker', () => {
    const input = { ...EMPTY, reconnect: [makePerson('r0'), makePerson('r1')] };

    const stream = buildTodayStream(input, { now: NOW });
    const caughtUpIndex = stream.findIndex((item) => item.kind === 'caughtUp');
    const firstReconnectIndex = stream.findIndex((item) => item.kind === 'nudge');

    expect(firstReconnectIndex).toBeGreaterThan(caughtUpIndex);
  });

  it('should omit the end marker when the reconnect feed exceeds the cap (more to reveal)', () => {
    const reconnect = Array.from({ length: 5 }, (_, i) => makePerson(`r-${i}`));

    const stream = buildTodayStream({ ...EMPTY, reconnect }, { now: NOW, maxReconnect: 2 });
    const reconnectShown = stream.filter((item) => item.kind === 'nudge');

    expect(reconnectShown).toHaveLength(2);
    expect(kindsOf(stream)).not.toContain('end');
  });

  it('should trim conversations older than the recency window', () => {
    const conversations = [
      makeConversation('recent', NOW - 2 * DAY_MS),
      makeConversation('stale', NOW - 60 * DAY_MS),
    ];

    const stream = buildTodayStream(
      { ...EMPTY, conversations },
      { now: NOW, conversationWindowMs: 30 * DAY_MS },
    );
    const conversationIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    expect(conversationIds).toEqual(['recent']);
  });

  it('should cap the conversation tier at maxConversations, keeping the newest', () => {
    const conversations = [
      makeConversation('a', NOW - 1 * DAY_MS),
      makeConversation('b', NOW - 2 * DAY_MS),
      makeConversation('c', NOW - 3 * DAY_MS),
      makeConversation('d', NOW - 4 * DAY_MS),
      makeConversation('e', NOW - 5 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW, maxConversations: 3 });
    const conversationIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    // The three newest conversations survive the cap; the older two are trimmed.
    expect(conversationIds).toEqual(['a', 'b', 'c']);
  });

  it('should dedupe repeated conversation entries for the same person, keeping the most recent', () => {
    const conversations = [
      makeConversation('dupe', NOW - 5 * DAY_MS),
      makeConversation('dupe', NOW - 1 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW });
    const dupeItems = stream.filter((item) => idOf(item) === 'dupe');

    expect(dupeItems).toHaveLength(1);
  });

  it('should keep recent threads above the divider and drop older ones into the history below', () => {
    const input = {
      ...EMPTY,
      conversations: [
        makeConversation('recent', NOW - 2 * 60 * 60 * 1000), // a couple hours ago → recent
        makeConversation('older', NOW - 5 * DAY_MS), // well before the cutoff → history
      ],
    };

    const stream = buildTodayStream(input, { now: NOW, recentSinceMs: NOW - DAY_MS });
    const caughtUpIndex = stream.findIndex((item) => item.kind === 'caughtUp');
    const recentIndex = stream.findIndex((item) => idOf(item) === 'recent');
    const olderIndex = stream.findIndex((item) => idOf(item) === 'older');

    expect(recentIndex).toBeGreaterThanOrEqual(0);
    expect(recentIndex).toBeLessThan(caughtUpIndex);
    expect(olderIndex).toBeGreaterThan(caughtUpIndex);
  });

  it('should intersperse the reconnect feed through the older-thread history at a fixed cadence', () => {
    const input = {
      ...EMPTY,
      // recentSinceMs=NOW forces every thread into the history so we can assert the merged order.
      conversations: [
        makeConversation('m0', NOW - 1 * DAY_MS),
        makeConversation('m1', NOW - 2 * DAY_MS),
        makeConversation('m2', NOW - 3 * DAY_MS),
        makeConversation('m3', NOW - 4 * DAY_MS),
      ],
      reconnect: [makePerson('r0'), makePerson('r1')],
    };

    const stream = buildTodayStream(input, { now: NOW, recentSinceMs: NOW });
    const belowCaughtUp = stream
      .slice(stream.findIndex((item) => item.kind === 'caughtUp') + 1)
      .filter((item) => item.kind === 'conversation' || item.kind === 'nudge')
      .map(idOf);

    // A suggestion leads, then 3 older threads, then the next suggestion, then the remaining thread.
    expect(belowCaughtUp).toEqual(['r0', 'm0', 'm1', 'm2', 'r1', 'm3']);
  });

  it('should always show recent threads and give older threads the leftover page budget', () => {
    const input = {
      ...EMPTY,
      conversations: [
        makeConversation('recent1', NOW - 2 * 60 * 60 * 1000),
        makeConversation('recent2', NOW - 3 * 60 * 60 * 1000),
        makeConversation('old1', NOW - 5 * DAY_MS),
        makeConversation('old2', NOW - 6 * DAY_MS),
      ],
    };

    // Budget of 2 is fully consumed by the two recent threads, so no older thread fits yet.
    const stream = buildTodayStream(input, {
      now: NOW,
      recentSinceMs: NOW - DAY_MS,
      maxConversations: 2,
    });
    const convoIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    expect(convoIds).toEqual(['recent1', 'recent2']);
    // Older threads were trimmed by the budget, so there's more to lazy-load — no end marker.
    expect(kindsOf(stream)).not.toContain('end');
  });

  it('should omit the end marker when older threads are trimmed by the page budget', () => {
    const input = {
      ...EMPTY,
      conversations: [
        makeConversation('a', NOW - 1 * DAY_MS),
        makeConversation('b', NOW - 2 * DAY_MS),
        makeConversation('c', NOW - 3 * DAY_MS),
      ],
    };

    const stream = buildTodayStream(input, {
      now: NOW,
      recentSinceMs: NOW,
      maxConversations: 2,
    });
    const convoIds = stream.filter((item) => item.kind === 'conversation').map(idOf);

    expect(convoIds).toEqual(['a', 'b']);
    expect(kindsOf(stream)).not.toContain('end');
  });

  it('should show the end marker once the whole history (older threads + reconnect) fits', () => {
    const input = {
      ...EMPTY,
      conversations: [makeConversation('old', NOW - 5 * DAY_MS)],
      reconnect: [makePerson('r', { lastContactAt: NOW - 7 * DAY_MS })],
    };

    const stream = buildTodayStream(input, { now: NOW, recentSinceMs: NOW });

    expect(kindsOf(stream)).toContain('end');
    expect(kindsOf(stream)[kindsOf(stream).length - 1]).toBe('end');
  });

  describe('recently-updated tier', () => {
    it('pins a recently-updated person at the top as an `updated` item, below birthdays/nudges and above conversations', () => {
      const input = {
        ...EMPTY,
        birthdays: [makePerson('bday')],
        nudges: [makePerson('nudge')],
        recentlyUpdated: [makePerson('updated')],
        conversations: [makeConversation('convo', NOW - 1 * DAY_MS)],
      };

      const stream = buildTodayStream(input, { now: NOW });

      // Reminders block order: birthday → nudge → updated → conversation.
      expect(kindsOf(stream).slice(0, 4)).toEqual(['birthday', 'nudge', 'updated', 'conversation']);
      expect(stream.find((i) => i.kind === 'updated')).toMatchObject({ key: 'updated-updated' });
    });

    it('drops a recently-updated person who is already a birthday/nudge (dedupe by precedence)', () => {
      const dupBirthday = makePerson('p1');
      const dupNudge = makePerson('p2');
      const input = {
        ...EMPTY,
        birthdays: [dupBirthday],
        nudges: [dupNudge],
        recentlyUpdated: [dupBirthday, dupNudge, makePerson('p3')],
      };

      const stream = buildTodayStream(input, { now: NOW });

      const updatedIds = stream.filter((i) => i.kind === 'updated').map(idOf);
      // p1/p2 shown as birthday/nudge; only the standalone p3 remains as `updated`.
      expect(updatedIds).toEqual(['p3']);
    });

    it('lets a thread active TODAY supersede the stale updated note (person falls through to a conversation)', () => {
      const input = {
        ...EMPTY,
        recentlyUpdated: [makePerson('p')],
        conversations: [makeConversation('p', NOW)], // a message today
      };

      const stream = buildTodayStream(input, { now: NOW });

      expect(kindsOf(stream)).not.toContain('updated');
      expect(stream.some((i) => i.kind === 'conversation' && idOf(i) === 'p')).toBe(true);
    });

    it('removes a recently-updated person from the reconnect feed (claimed above)', () => {
      const shared = makePerson('p', { lastContactAt: NOW - 30 * DAY_MS });
      const input = { ...EMPTY, recentlyUpdated: [shared], reconnect: [shared] };

      const stream = buildTodayStream(input, { now: NOW });

      expect(stream.filter((i) => idOf(i) === 'p')).toHaveLength(1);
      expect(stream.find((i) => idOf(i) === 'p')!.kind).toBe('updated');
    });
  });
});
