/// <reference types="jest" />
import type { Person } from '@/data/types';

import {
  filterComposeCircles,
  filterComposeContacts,
  looksLikePhoneQuery,
  numberIsKnown,
} from './compose-recipients';

const person = (over: Partial<Person> & { id: string; name: string }): Person =>
  ({
    initials: over.name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle: 'network',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    lastContactDays: 3,
    lastContactAt: 0,
    hasRealContact: true,
    rhythmProgress: 0,
    intervalDays: 30,
    score: 50,
    ...over,
  }) as Person;

const PEOPLE: Person[] = [
  person({ id: 'p1', name: 'Alice Baker', phone: '+1 (415) 555-0100', email: 'alice@example.com' }),
  person({ id: 'p2', name: 'Bob Carter', phone: '+1 (212) 555-0199' }),
  person({ id: 'p3', name: 'Carol Diaz', email: 'carol@work.io' }),
];

describe('looksLikePhoneQuery', () => {
  it('treats a phone-shaped string with 5+ digits as a number', () => {
    expect(looksLikePhoneQuery('4155550100')).toBe(true);
    expect(looksLikePhoneQuery('+1 (415) 555-0100')).toBe(true);
    expect(looksLikePhoneQuery('212-555')).toBe(true); // 6 digits
  });

  it('rejects names and short digit fragments', () => {
    expect(looksLikePhoneQuery('Alice')).toBe(false);
    expect(looksLikePhoneQuery('bob 212')).toBe(false); // has letters
    expect(looksLikePhoneQuery('123')).toBe(false); // < 5 digits
    expect(looksLikePhoneQuery('')).toBe(false);
  });
});

describe('filterComposeContacts', () => {
  it('matches on a case-insensitive name substring', () => {
    expect(filterComposeContacts(PEOPLE, 'ali').map((p) => p.id)).toEqual(['p1']);
    expect(filterComposeContacts(PEOPLE, 'CAR').map((p) => p.id).sort()).toEqual(['p2', 'p3']);
  });

  it('matches on email', () => {
    expect(filterComposeContacts(PEOPLE, 'work.io').map((p) => p.id)).toEqual(['p3']);
  });

  it('matches on a digits-only phone substring once 3+ digits are typed', () => {
    expect(filterComposeContacts(PEOPLE, '212').map((p) => p.id)).toEqual(['p2']);
    // 2 digits is too short to match a phone — only name/email hits count.
    expect(filterComposeContacts(PEOPLE, '21')).toEqual([]);
  });

  it('returns nothing for an empty query and respects the limit', () => {
    expect(filterComposeContacts(PEOPLE, '')).toEqual([]);
    expect(filterComposeContacts(PEOPLE, 'a', 1)).toHaveLength(1);
  });
});

describe('filterComposeCircles', () => {
  const CIRCLES = [
    { key: 'inner', label: 'Inner circle' },
    { key: 'network', label: 'Network' },
    { key: 'new', label: 'New friends' },
  ];

  it('returns every circle for an empty query (resting state)', () => {
    expect(filterComposeCircles(CIRCLES, '').map((c) => c.key)).toEqual(['inner', 'network', 'new']);
    expect(filterComposeCircles(CIRCLES, '   ').map((c) => c.key)).toEqual([
      'inner',
      'network',
      'new',
    ]);
  });

  it('narrows to circles whose label contains the query (case-insensitive)', () => {
    expect(filterComposeCircles(CIRCLES, 'net').map((c) => c.key)).toEqual(['network']);
    expect(filterComposeCircles(CIRCLES, 'CIRCLE').map((c) => c.key)).toEqual(['inner']);
    expect(filterComposeCircles(CIRCLES, 'friend').map((c) => c.key)).toEqual(['new']);
    expect(filterComposeCircles(CIRCLES, 'zzz')).toEqual([]);
  });
});

describe('numberIsKnown', () => {
  it('is true when a person already owns those digits', () => {
    expect(numberIsKnown(PEOPLE, '4155550100')).toBe(true);
    expect(numberIsKnown(PEOPLE, '(415) 555-0100')).toBe(true);
  });

  it('is false for an unknown number or empty input', () => {
    expect(numberIsKnown(PEOPLE, '9998887777')).toBe(false);
    expect(numberIsKnown(PEOPLE, '')).toBe(false);
  });
});
