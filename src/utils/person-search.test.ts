import type { Person } from '@/data/types';

import {
  buildPeopleByIdentity,
  buildPersonHaystack,
  handleIdentityKey,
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

  it('should match on the mailing address by street, city, region, and postal code', () => {
    const person = makePerson({
      mailingAddress: '12 Baker Street, London, Ontario, N6A 3K7, Canada',
    });

    const byStreet = personMatchesQuery(person, 'baker street');
    const byCity = personMatchesQuery(person, 'london');
    const byRegion = personMatchesQuery(person, 'ontario');
    const byPostal = personMatchesQuery(person, 'n6a 3k7');
    const byCountry = personMatchesQuery(person, 'canada');

    expect(byStreet).toBe(true);
    expect(byCity).toBe(true);
    expect(byRegion).toBe(true);
    expect(byPostal).toBe(true);
    expect(byCountry).toBe(true);
  });

  it('should NOT match an address component the person does not have', () => {
    const person = makePerson({ mailingAddress: '12 Baker Street, London, UK' });

    const matched = personMatchesQuery(person, 'toronto');

    expect(matched).toBe(false);
  });

  it('should match on a tag supplied as an extra', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const byRole = personMatchesQuery(person, 'product manager', ['Product Manager', 'climbing']);
    const byInterest = personMatchesQuery(person, 'climbing', ['Product Manager', 'climbing']);

    expect(byRole).toBe(true);
    expect(byInterest).toBe(true);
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

  it('should AND-match tokens that land in DIFFERENT fields — name + mailing address', () => {
    const person = makePerson({ name: 'David Levine', mailingAddress: '7 Blackcomb Way, Whistler, BC' });

    const matched = personMatchesAllTerms(person, ['david', 'whistler']);

    expect(matched).toBe(true);
  });

  it('should AND-match a name token and a tag token supplied as an extra', () => {
    const person = makePerson({ name: 'Ada Lovelace' });

    const matched = personMatchesAllTerms(person, ['ada', 'climbing'], ['Product Manager', 'climbing']);
    const missing = personMatchesAllTerms(person, ['ada', 'surfing'], ['Product Manager', 'climbing']);

    expect(matched).toBe(true);
    expect(missing).toBe(false);
  });

  it('should AND-match tokens across name + a tag-like freeform note', () => {
    const person = makePerson({ name: 'David Levine', contactNote: 'ski crew · whistler · summit series' });

    const matched = personMatchesAllTerms(person, ['david', 'whistler']);

    expect(matched).toBe(true);
  });

  it('should be independent of token order (whistler david === david whistler)', () => {
    const person = makePerson({ name: 'David Levine', mailingAddress: 'Whistler, BC' });

    const forward = personMatchesAllTerms(person, ['david', 'whistler']);
    const reversed = personMatchesAllTerms(person, ['whistler', 'david']);

    expect(forward).toBe(true);
    expect(reversed).toBe(true);
  });

  it('should NOT match when any single token lands in no field', () => {
    const person = makePerson({ name: 'David Levine', mailingAddress: 'Whistler, BC' });

    const matched = personMatchesAllTerms(person, ['david', 'surfing']);

    expect(matched).toBe(false);
  });

  it('should still match a single-token query as before (no regression)', () => {
    const person = makePerson({ name: 'David Levine', mailingAddress: 'Whistler, BC' });

    const byName = personMatchesAllTerms(person, ['david']);
    const byAddress = personMatchesAllTerms(person, ['whistler']);

    expect(byName).toBe(true);
    expect(byAddress).toBe(true);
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

describe('handleIdentityKey', () => {
  it('should key a phone handle on its last 10 digits (country-code robust)', () => {
    const withCountryCode = handleIdentityKey('+1 (604) 257-7173');
    const plain = handleIdentityKey('604-257-7173');

    expect(withCountryCode).toBe('phone:6042577173');
    expect(plain).toBe('phone:6042577173');
  });

  it('should key an email handle on its lowercased address', () => {
    const key = handleIdentityKey('  Warwick.Holland@RBC.com ');

    expect(key).toBe('email:warwick.holland@rbc.com');
  });

  it('should return null for a blank or unusable handle', () => {
    const blank = handleIdentityKey('   ');
    const missing = handleIdentityKey(undefined);
    const tooShort = handleIdentityKey('123');

    expect(blank).toBe(null);
    expect(missing).toBe(null);
    expect(tooShort).toBe(null);
  });
});

describe('buildPeopleByIdentity', () => {
  it('should index people by their primary phone and email so a handle resolves the owner', () => {
    const warwick = makePerson({
      id: 'contact_x',
      name: 'Warwick Holland',
      phone: '+1 604 257 7173',
      email: 'warwick.holland@rbc.com',
    });
    const byIdentity = buildPeopleByIdentity([warwick]);

    const byPhone = byIdentity.get(handleIdentityKey('+16042577173') ?? '');
    const byEmail = byIdentity.get(handleIdentityKey('warwick.holland@rbc.com') ?? '');

    expect(byPhone).toBe(warwick);
    expect(byEmail).toBe(warwick);
  });

  it('should let the first person win a shared identity key (stable with list order)', () => {
    const first = makePerson({ id: 'a', name: 'Ada', phone: '604-257-7173' });
    const second = makePerson({ id: 'b', name: 'Grace', phone: '+1-604-257-7173' });

    const byIdentity = buildPeopleByIdentity([first, second]);
    const resolved = byIdentity.get('phone:6042577173');

    expect(resolved).toBe(first);
  });

  it('should skip people with no usable phone or email', () => {
    const nameOnly = makePerson({ id: 'n', name: 'No Contact', phone: undefined, email: undefined });

    const byIdentity = buildPeopleByIdentity([nameOnly]);

    expect(byIdentity.size).toBe(0);
  });
});
