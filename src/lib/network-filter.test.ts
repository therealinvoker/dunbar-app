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
  it('should read the contacts connector from inContacts', () => {
    const person = makePerson({ inContacts: true, hasMeetings: false, hasMessages: false });

    const result = personHasConnector(person, 'contacts');

    expect(result).toBe(true);
  });

  it('should read the calendar connector from hasMeetings', () => {
    const person = makePerson({ inContacts: false, hasMeetings: true, hasMessages: false });

    const result = personHasConnector(person, 'calendar');

    expect(result).toBe(true);
  });

  it('should read the messages connector from hasMessages', () => {
    const person = makePerson({ inContacts: false, hasMeetings: false, hasMessages: true });

    const result = personHasConnector(person, 'messages');

    expect(result).toBe(true);
  });

  it('should treat undefined flags as no signal', () => {
    const person = makePerson();

    const result = personHasConnector(person, 'contacts');

    expect(result).toBe(false);
  });
});

describe('matchesConnectorFilter', () => {
  it('should match everyone when no connectors are selected', () => {
    const person = makePerson();

    const result = matchesConnectorFilter(person, new Set());

    expect(result).toBe(true);
  });

  it('should match when the person has a signal from any selected connector (union)', () => {
    const person = makePerson({ inContacts: false, hasMeetings: true, hasMessages: false });

    const result = matchesConnectorFilter(person, new Set<Connector>(['contacts', 'calendar']));

    expect(result).toBe(true);
  });

  it('should not match when the person has none of the selected connectors', () => {
    const person = makePerson({ inContacts: false, hasMeetings: false, hasMessages: true });

    const result = matchesConnectorFilter(person, new Set<Connector>(['contacts', 'calendar']));

    expect(result).toBe(false);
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
  const contactsOnly = makePerson({ id: 'contacts', name: 'Cara', inContacts: true, score: 20 });
  const calendarOnly = makePerson({ id: 'calendar', name: 'Cal', hasMeetings: true, score: 80 });
  const messagesOnly = makePerson({ id: 'messages', name: 'Max', hasMessages: true, score: 50 });
  const noSignal = makePerson({ id: 'none', name: 'Nora', score: 99 });
  const people = [contactsOnly, calendarOnly, messagesOnly, noSignal];

  it('should return a copy of everyone (unfiltered) when no connectors are selected', () => {
    const result = filterAndRankByConnector(people, new Set());

    expect(result).toEqual(people);
    expect(result).not.toBe(people);
  });

  it('should keep only union members and sort them by score descending', () => {
    const result = filterAndRankByConnector(people, new Set<Connector>(['calendar', 'messages']));

    expect(result.map((p) => p.id)).toEqual(['calendar', 'messages']);
  });

  it('should exclude people with no signal from a selected connector even if their score is high', () => {
    const result = filterAndRankByConnector(people, new Set<Connector>(['contacts']));

    expect(result.map((p) => p.id)).toEqual(['contacts']);
  });

  it('should not mutate the input array', () => {
    const input = [...people];

    filterAndRankByConnector(input, new Set<Connector>(['calendar', 'messages']));

    expect(input).toEqual(people);
  });
});

describe('selectedConnectorLabels', () => {
  it('should return labels in display order regardless of selection order', () => {
    const result = selectedConnectorLabels(new Set<Connector>(['messages', 'contacts']));

    expect(result).toEqual(['Contacts', 'Messages']);
  });

  it('should return an empty list when nothing is selected', () => {
    const result = selectedConnectorLabels(new Set());

    expect(result).toEqual([]);
  });
});
