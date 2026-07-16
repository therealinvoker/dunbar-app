/// <reference types="jest" />
import {
  compareByFrequency,
  filterAndRankByConnector,
  matchesConnectorFilter,
  personHasConnector,
  selectedConnectorLabels,
  type Connector,
} from './network-filter';
import type { Person } from '@/data/types';

function makePerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'p',
    name: 'Person',
    initials: 'P',
    circle: 'network',
    cadence: 'Yearly',
    channelLabel: '',
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...overrides,
  };
}

describe('personHasConnector', () => {
  it('should read the email channel from a non-empty email', () => {
    const person = makePerson({ email: 'ada@example.com' });

    const result = personHasConnector(person, 'email');

    expect(result).toBe(true);
  });

  it('should read the phone channel from a non-empty phone', () => {
    const person = makePerson({ phone: '+15550001111' });

    const result = personHasConnector(person, 'phone');

    expect(result).toBe(true);
  });

  it('should read the calendar channel from hasMeetings', () => {
    const person = makePerson({ hasMeetings: true });

    const result = personHasConnector(person, 'calendar');

    expect(result).toBe(true);
  });

  it('should read the social channel from hasSocial', () => {
    const person = makePerson({ hasSocial: true });

    const result = personHasConnector(person, 'social');

    expect(result).toBe(true);
  });

  it('should treat a blank email/phone string as no signal', () => {
    const person = makePerson({ email: '   ', phone: '' });

    const emailResult = personHasConnector(person, 'email');
    const phoneResult = personHasConnector(person, 'phone');

    expect(emailResult).toBe(false);
    expect(phoneResult).toBe(false);
  });

  it('should treat undefined flags as no signal', () => {
    const person = makePerson();

    const result = personHasConnector(person, 'email');

    expect(result).toBe(false);
  });
});

describe('matchesConnectorFilter', () => {
  it('should match everyone when no connectors are selected', () => {
    const person = makePerson();

    const result = matchesConnectorFilter(person, new Set());

    expect(result).toBe(true);
  });

  it('should match only when the person has every selected channel (intersection)', () => {
    const person = makePerson({ email: 'ada@example.com', hasMeetings: true });

    const result = matchesConnectorFilter(person, new Set<Connector>(['email', 'calendar']));

    expect(result).toBe(true);
  });

  it('should not match when the person is missing any one selected channel', () => {
    const person = makePerson({ email: 'ada@example.com', hasMeetings: false });

    const result = matchesConnectorFilter(person, new Set<Connector>(['email', 'calendar']));

    expect(result).toBe(false);
  });

  it('should not match when the person has none of the selected channels', () => {
    const person = makePerson({ hasSocial: true });

    const result = matchesConnectorFilter(person, new Set<Connector>(['email', 'calendar']));

    expect(result).toBe(false);
  });

  it('should require all four channels when all four chips are selected', () => {
    const onAll = makePerson({
      email: 'ada@example.com',
      phone: '+15550001111',
      hasMeetings: true,
      hasSocial: true,
    });
    const missingOne = makePerson({
      email: 'ada@example.com',
      phone: '+15550001111',
      hasMeetings: true,
      hasSocial: false,
    });
    const selected = new Set<Connector>(['email', 'phone', 'calendar', 'social']);

    const onAllResult = matchesConnectorFilter(onAll, selected);
    const missingOneResult = matchesConnectorFilter(missingOne, selected);

    expect(onAllResult).toBe(true);
    expect(missingOneResult).toBe(false);
  });
});

describe('compareByFrequency', () => {
  it('should order higher score first', () => {
    const high = makePerson({ id: 'h', score: 90 });
    const low = makePerson({ id: 'l', score: 10 });

    const result = compareByFrequency(high, low);

    expect(result).toBeLessThan(0);
  });

  it('should tie-break equal scores by most-recent contact', () => {
    const recent = makePerson({ id: 'r', score: 50, lastContactAt: 2000 });
    const older = makePerson({ id: 'o', score: 50, lastContactAt: 1000 });

    const result = compareByFrequency(recent, older);

    expect(result).toBeLessThan(0);
  });

  it('should tie-break equal score and recency by name ascending', () => {
    const anna = makePerson({ id: 'a', name: 'Anna', score: 50, lastContactAt: 1000 });
    const zoe = makePerson({ id: 'z', name: 'Zoe', score: 50, lastContactAt: 1000 });

    const result = compareByFrequency(anna, zoe);

    expect(result).toBeLessThan(0);
  });

  it('should treat a missing score as zero', () => {
    const scored = makePerson({ id: 's', score: 5 });
    const unscored = makePerson({ id: 'u' });

    const result = compareByFrequency(scored, unscored);

    expect(result).toBeLessThan(0);
  });
});

describe('filterAndRankByConnector', () => {
  const emailOnly = makePerson({ id: 'email', name: 'Cara', email: 'cara@x.com', score: 20 });
  const calendarOnly = makePerson({ id: 'calendar', name: 'Cal', hasMeetings: true, score: 80 });
  const socialOnly = makePerson({ id: 'social', name: 'Max', hasSocial: true, score: 50 });
  const noSignal = makePerson({ id: 'none', name: 'Nora', score: 99 });
  // Present on email + calendar (but not phone/social) — the intersection pivot.
  const emailAndCalendar = makePerson({
    id: 'email+calendar',
    name: 'Cody',
    email: 'cody@x.com',
    hasMeetings: true,
    score: 70,
  });
  // Present on all four channels — survives every selection.
  const onAll = makePerson({
    id: 'all',
    name: 'Alex',
    email: 'alex@x.com',
    phone: '+15550002222',
    hasMeetings: true,
    hasSocial: true,
    score: 60,
  });
  const people = [emailOnly, calendarOnly, socialOnly, noSignal, emailAndCalendar, onAll];

  it('should return a copy of everyone (unfiltered) when no channels are selected', () => {
    const result = filterAndRankByConnector(people, new Set());

    expect(result).toEqual(people);
    expect(result).not.toBe(people);
  });

  it('should keep only the intersection members and sort them by score descending', () => {
    const result = filterAndRankByConnector(people, new Set<Connector>(['email', 'calendar']));

    expect(result.map((p) => p.id)).toEqual(['email+calendar', 'all']);
  });

  it('should exclude people missing any selected channel even if their score is high', () => {
    const result = filterAndRankByConnector(people, new Set<Connector>(['email']));

    expect(result.map((p) => p.id)).toEqual(['email+calendar', 'all', 'email']);
  });

  it('should monotonically shrink (or hold) the result as more channels are selected', () => {
    const email = filterAndRankByConnector(people, new Set<Connector>(['email']));
    const emailCalendar = filterAndRankByConnector(
      people,
      new Set<Connector>(['email', 'calendar']),
    );
    const emailCalendarPhone = filterAndRankByConnector(
      people,
      new Set<Connector>(['email', 'calendar', 'phone']),
    );

    expect(emailCalendar.length).toBeLessThanOrEqual(email.length);
    expect(emailCalendarPhone.length).toBeLessThanOrEqual(emailCalendar.length);
    expect(emailCalendarPhone.map((p) => p.id)).toEqual(['all']);
  });

  it('should not mutate the input array', () => {
    const input = [...people];

    filterAndRankByConnector(input, new Set<Connector>(['email', 'calendar']));

    expect(input).toEqual(people);
  });
});

describe('selectedConnectorLabels', () => {
  it('should return labels in display order regardless of selection order', () => {
    const result = selectedConnectorLabels(new Set<Connector>(['social', 'email']));

    expect(result).toEqual(['Email', 'Social']);
  });

  it('should return an empty list when nothing is selected', () => {
    const result = selectedConnectorLabels(new Set());

    expect(result).toEqual([]);
  });
});
