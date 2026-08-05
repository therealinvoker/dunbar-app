/// <reference types="jest" />
import type { Person } from '@/data/types';
import type { PooledContribution } from '@/hooks/use-shared-circle-rosters';

import {
  buildPooledDisplayPerson,
  dedupePooledContributions,
  isPooledCardId,
  pooledCardId,
} from './pooled-display';

const makePerson = (id: string, name: string, extra: Partial<Person> = {}): Person =>
  ({
    id,
    name,
    initials: 'AT',
    circle: 'close',
    cadence: 'Monthly',
    channelLabel: '',
    lastContactDays: 3,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0.5,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
  }) as unknown as Person;

const makePooled = (
  id: string,
  name: string,
  extra: Partial<PooledContribution> = {},
): PooledContribution => ({
  id,
  localContribId: id.split(':').slice(2).join(':') || id,
  name,
  phone: null,
  email: null,
  note: null,
  photoThumb: null,
  mine: true,
  ...extra,
});

describe('dedupePooledContributions', () => {
  it('should drop a pooled contribution already shown as a personal member (by local id)', () => {
    const members = [makePerson('b', 'Alan Turing')];
    const roster = [
      makePooled('sc-1:me:b', 'Alan Turing', { localContribId: 'b' }),
      makePooled('sc-1:me:vc1', 'Vera Rubin', { localContribId: 'vc1' }),
    ];

    const deduped = dedupePooledContributions(roster, members);

    expect(deduped.map((r) => r.name)).toEqual(['Vera Rubin']);
  });

  it('should drop a peer contribution matching a member by name + phone (formatting-insensitive)', () => {
    const members = [makePerson('b', 'Alan Turing', { phone: '+1 (555) 123-4567' })];
    const roster = [
      makePooled('sc-1:peer:z', 'Alan Turing', { localContribId: 'z', phone: '5551234567', mine: false }),
    ];

    const deduped = dedupePooledContributions(roster, members);

    expect(deduped).toHaveLength(0);
  });

  it('should keep every pooled contribution when the circle has no personal members', () => {
    const roster = [
      makePooled('sc-1:me:vc1', 'Jeff Lieberman', { localContribId: 'vc1' }),
      makePooled('sc-1:peer:vc2', 'Jennah Dohms', { localContribId: 'vc2', mine: false }),
    ];

    const deduped = dedupePooledContributions(roster, []);

    expect(deduped.map((r) => r.name)).toEqual(['Jeff Lieberman', 'Jennah Dohms']);
  });

  it('should return an empty array for an empty roster without touching members', () => {
    const members = [makePerson('b', 'Alan Turing')];

    const deduped = dedupePooledContributions([], members);

    expect(deduped).toEqual([]);
  });
});

describe('pooledCardId / isPooledCardId', () => {
  it('should mint an id distinguishable from a real person id', () => {
    const cardId = pooledCardId('sc-1:peer:vc2');

    expect(isPooledCardId(cardId)).toBe(true);
    expect(isPooledCardId('sc-1:peer:vc2')).toBe(false);
    expect(isPooledCardId('a-real-person-id')).toBe(false);
  });
});

describe('buildPooledDisplayPerson', () => {
  it('should build a read-only Person carrying the contribution fields', () => {
    const contribution = makePooled('sc-1:peer:vc2', 'Jennah Dohms', {
      localContribId: 'vc2',
      phone: '555-2',
      email: 'jennah@example.com',
      photoThumb: 'data:image/jpeg;base64,AAAA',
      mine: false,
    });

    const person = buildPooledDisplayPerson(contribution, 'vcs' as Person['circle']);

    expect(person).toMatchObject({
      id: pooledCardId('sc-1:peer:vc2'),
      name: 'Jennah Dohms',
      circle: 'vcs',
      phone: '555-2',
      email: 'jennah@example.com',
      photoUri: 'data:image/jpeg;base64,AAAA',
      hasRealContact: false,
    });
    expect(isPooledCardId(person.id)).toBe(true);
  });

  it('should fall back to a placeholder name when the contribution has none', () => {
    const contribution = makePooled('sc-1:peer:vc3', '   ', { localContribId: 'vc3' });

    const person = buildPooledDisplayPerson(contribution, 'vcs' as Person['circle']);

    expect(person.name).toBe('Contact');
  });
});
