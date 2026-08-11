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

describe('buildTodayStream', () => {
  it('should render only the caught-up and end markers when every input is empty', () => {
    const stream = buildTodayStream(EMPTY, { now: NOW });

    const kinds = stream.map((item) => item.kind);

    expect(kinds).toEqual(['caughtUp', 'end']);
  });

  it('should order conversations newest-first', () => {
    const conversations = [
      makeConversation('old', NOW - 5 * DAY_MS),
      makeConversation('newest', NOW - 1 * DAY_MS),
      makeConversation('mid', NOW - 3 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW });
    const conversationIds = stream
      .filter((item) => item.kind === 'conversation')
      .map(idOf);

    expect(conversationIds).toEqual(['newest', 'mid', 'old']);
  });

  it('should break equal-timestamp conversation ties by id for a stable order', () => {
    const conversations = [
      makeConversation('bravo', NOW - 2 * DAY_MS),
      makeConversation('alpha', NOW - 2 * DAY_MS),
    ];

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW });
    const conversationIds = stream
      .filter((item) => item.kind === 'conversation')
      .map(idOf);

    expect(conversationIds).toEqual(['alpha', 'bravo']);
  });

  it('should pin birthdays to the very top, ahead of conversations and nudges', () => {
    const input = {
      ...EMPTY,
      birthdays: [makePerson('bday')],
      conversations: [makeConversation('conv', NOW - 1 * DAY_MS)],
      nudges: [makePerson('nudge')],
    };

    const stream = buildTodayStream(input, { now: NOW });
    const firstItem = stream[0];

    expect(firstItem).toEqual({ kind: 'birthday', key: 'birthday-bday', person: input.birthdays[0] });
  });

  it('should interleave one nudge after every N conversations, trailing the rest', () => {
    const conversations = Array.from({ length: 6 }, (_, i) =>
      makeConversation(`conv-${i}`, NOW - (i + 1) * DAY_MS),
    );
    const nudges = [makePerson('n0'), makePerson('n1'), makePerson('n2')];

    const stream = buildTodayStream({ ...EMPTY, conversations, nudges }, { now: NOW, nudgeInterval: 3 });
    const bodyIds = stream
      .slice(0, stream.findIndex((item) => item.kind === 'caughtUp'))
      .map(idOf);

    // conv0,1,2, n0, conv3,4,5, n1, then the leftover n2 before caught-up.
    expect(bodyIds).toEqual([
      'conv-0', 'conv-1', 'conv-2', 'n0', 'conv-3', 'conv-4', 'conv-5', 'n1', 'n2',
    ]);
  });

  it('should place all nudges in order when there are no conversations to interleave with', () => {
    const nudges = [makePerson('n0'), makePerson('n1')];

    const stream = buildTodayStream({ ...EMPTY, nudges }, { now: NOW });
    const beforeCaughtUp = stream
      .slice(0, stream.findIndex((item) => item.kind === 'caughtUp'))
      .map(idOf);

    expect(beforeCaughtUp).toEqual(['n0', 'n1']);
  });

  it('should render a person who is BOTH a nudge and a conversation once, as a nudge', () => {
    const input = {
      ...EMPTY,
      nudges: [makePerson('dual')],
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
    const kinds = stream.map((item) => item.kind);
    const reconnectShown = stream.filter((item) => item.kind === 'nudge');

    expect(reconnectShown).toHaveLength(2);
    expect(kinds).not.toContain('end');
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
    const conversationIds = stream
      .filter((item) => item.kind === 'conversation')
      .map(idOf);

    expect(conversationIds).toEqual(['recent']);
  });

  it('should cap the number of conversation rows to maxConversations', () => {
    const conversations = Array.from({ length: 10 }, (_, i) =>
      makeConversation(`conv-${i}`, NOW - (i + 1) * DAY_MS),
    );

    const stream = buildTodayStream({ ...EMPTY, conversations }, { now: NOW, maxConversations: 4 });
    const conversationCount = stream.filter((item) => item.kind === 'conversation').length;

    expect(conversationCount).toBe(4);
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
