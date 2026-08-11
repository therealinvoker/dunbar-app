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
  if (item.kind === 'birthday' || item.kind === 'nudge') return item.person.id;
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
});
