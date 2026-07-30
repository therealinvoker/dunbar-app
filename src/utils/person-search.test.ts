import type { Person } from '@/data/types';

import {
  buildPersonHaystack,
  personMatchesAllTerms,
  personMatchesQuery,
} from './person-search';

const makePerson = (extra: Partial<Person> = {}): Person =>
  ({
    id: 'p1',
    name: 'Ada Lovelace',
    initials: 'AL',
    circle: 'inner',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    lastContactDays: 3,
    lastContactAt: 0,
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
  }) as unknown as Person;

describe('personMatchesQuery', () => {
  it('should match on name (regression)', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesQuery(person, 'ada');

    expect(matched).toBe(true);
  });

  it('should match on primary phone and email (regression)', () => {
    const person = makePerson({ phone: '+1-604-555-0199', email: 'ada@analytical.engine' });

    const byPhone = personMatchesQuery(person, '0199');
    const byEmail = personMatchesQuery(person, 'analytical.engine');

    expect(byPhone).toBe(true);
    expect(byEmail).toBe(true);
  });

  it('should match on the mailing address', () => {
    const person = makePerson({ mailingAddress: '12 Baker Street, London, UK' });

    const byStreet = personMatchesQuery(person, 'baker street');
    const byCity = personMatchesQuery(person, 'london');

    expect(byStreet).toBe(true);
    expect(byCity).toBe(true);
  });

  it('should match on the freeform contact note', () => {
    const person = makePerson({ contactNote: 'Met at the jazz festival in Montreal' });

    const matched = personMatchesQuery(person, 'jazz festival');

    expect(matched).toBe(true);
  });

  it('should match on a family member name supplied as an extra', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesQuery(person, 'byron', ['Byron', 'Child']);

    expect(matched).toBe(true);
  });

  it('should match on a relationship label supplied as an extra', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesQuery(person, 'sibling', ['Charles Babbage', 'Sibling']);

    expect(matched).toBe(true);
  });

  it('should match on a free-text family name supplied as an extra', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesQuery(person, 'little annabella', ['Little Annabella', 'Child']);

    expect(matched).toBe(true);
  });

  it('should be case-insensitive', () => {
    const person = makePerson({ name: 'Ada Lovelace', email: 'Ada@Engine.io' });

    const byName = personMatchesQuery(person, 'ADA LOVELACE');
    const byEmail = personMatchesQuery(person, 'ada@engine.IO');

    expect(byName).toBe(true);
    expect(byEmail).toBe(true);
  });

  it('should not match when the query appears in no searchable field', () => {
    const person = makePerson({ name: 'Ada Lovelace', contactNote: 'loves math' });

    const matched = personMatchesQuery(person, 'surfing', ['Byron', 'Child']);

    expect(matched).toBe(false);
  });

  it('should return true for an empty / whitespace query (no-filter contract)', () => {
    const person = makePerson();

    const emptyQuery = personMatchesQuery(person, '');
    const whitespaceQuery = personMatchesQuery(person, '   ');

    expect(emptyQuery).toBe(true);
    expect(whitespaceQuery).toBe(true);
  });
});

describe('personMatchesAllTerms', () => {
  it('should match only when EVERY term lands across the union of fields', () => {
    const person = makePerson({ name: 'Ada Lovelace', phone: '+1-604-555-0199' });

    const bothTerms = personMatchesAllTerms(person, ['ada', '0199']);
    const missingTerm = personMatchesAllTerms(person, ['ada', '9999']);

    expect(bothTerms).toBe(true);
    expect(missingTerm).toBe(false);
  });

  it('should match a term against a family extra alongside a name term', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesAllTerms(person, ['ada', 'sibling'], ['Charles Babbage', 'Sibling']);

    expect(matched).toBe(true);
  });

  it('should return false for an empty term list (overlay contract)', () => {
    const person = makePerson();

    const matched = personMatchesAllTerms(person, []);

    expect(matched).toBe(false);
  });
});

describe('buildPersonHaystack', () => {
  it('should fold every searchable field plus extras into one lowercased string', () => {
    const person = makePerson({
      name: 'Ada Lovelace',
      phone: '+1-604-555-0199',
      email: 'ada@engine.io',
      contactNote: 'Loves math',
      mailingAddress: '12 Baker Street',
    });

    const haystack = buildPersonHaystack(person, ['Byron', 'Child']);

    expect(haystack).toBe(
      'ada lovelace +1-604-555-0199 ada@engine.io loves math 12 baker street byron child',
    );
  });

  it('should omit absent fields without leaving stray separators', () => {
    const person = makePerson({ name: 'Ada Lovelace', phone: undefined, email: undefined });

    const haystack = buildPersonHaystack(person);

    expect(haystack).toBe('ada lovelace');
  });
});
