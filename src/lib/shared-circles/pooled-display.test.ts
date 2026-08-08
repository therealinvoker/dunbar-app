/// <reference types="jest" />
import { Platform } from 'react-native';

import type { Person } from '@/data/types';
import type { PooledContribution } from '@/hooks/use-shared-circle-rosters';

import {
  buildPooledDisplayPerson,
  dedupePooledContributions,
  isPooledCardId,
  pooledCardId,
  pooledContributionPhoto,
  sortPooledContributions,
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
  wireId: id.split(':').slice(1).join(':') || id,
  contributorId: id.split(':')[1] ?? 'me',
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

describe('pooledContributionPhoto', () => {
  const DATA = 'data:image/jpeg;base64,AAAA';
  const OTHER = 'data:image/jpeg;base64,BBBB';

  it('should resolve a MINE card from the linked local person by id', () => {
    const contribution = makePooled('sc-1:me:p1', 'Vera Rubin', { localContribId: 'p1' });
    const peopleById = new Map([['p1', makePerson('p1', 'Vera Rubin', { photoUri: DATA })]]);

    expect(pooledContributionPhoto(contribution, peopleById)).toBe(DATA);
  });

  it('should recover the face by name+handle when the contribution is keyed to a no-photo stub', () => {
    // The reported bug: the contribution points at a `cal_…`/`manual_…` duplicate
    // stub (no photo) while the real ABPerson row carries the photo. A name+email
    // match to that local row recovers the face instead of falling to initials.
    const contribution = makePooled('sc-1:me:cal_amb', 'Ambrosia Vertesi', {
      localContribId: 'cal_amb',
      email: 'ambrosia@vertesi.com',
    });
    const peopleById = new Map([
      ['cal_amb', makePerson('cal_amb', 'Ambrosia Vertesi', { email: 'ambrosia@vertesi.com' })],
      [
        'ab_amb',
        makePerson('ab_amb', 'Ambrosia Vertesi', { email: 'ambrosia@vertesi.com', photoUri: DATA }),
      ],
    ]);

    expect(pooledContributionPhoto(contribution, peopleById)).toBe(DATA);
  });

  it('should recover a PEER card face from a matching local person with a photo', () => {
    // A peer sent no thumbnail, but the same person exists locally WITH a photo —
    // matched by name + phone (last-10 digits collapse formatting differences).
    const contribution = makePooled('sc-1:peer:z', 'Azim Jamal', {
      localContribId: 'z',
      phone: '(555) 123-4567',
      photoThumb: null,
      mine: false,
    });
    const peopleById = new Map([
      ['ab', makePerson('ab', 'Azim Jamal', { phone: '+1 555 123 4567', photoUri: DATA })],
    ]);

    expect(pooledContributionPhoto(contribution, peopleById)).toBe(DATA);
  });

  it('should use the carried inline thumbnail when no local person matches', () => {
    const contribution = makePooled('sc-1:peer:z', 'Nobody Local', {
      localContribId: 'z',
      photoThumb: OTHER,
      mine: false,
    });

    expect(pooledContributionPhoto(contribution, new Map())).toBe(OTHER);
  });

  it('should return undefined when there is no face anywhere', () => {
    const contribution = makePooled('sc-1:peer:z', 'Nobody', { localContribId: 'z', mine: false });

    expect(pooledContributionPhoto(contribution, new Map())).toBeUndefined();
  });

  describe('on web / Mac desktop', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
      (Platform as { OS: string }).OS = 'web';
    });

    afterEach(() => {
      (Platform as { OS: string }).OS = originalOS;
    });

    it('should prefer a loadable inline thumb over an unloadable local file ref', () => {
      const contribution = makePooled('sc-1:me:p1', 'Vera Rubin', {
        localContribId: 'p1',
        photoThumb: DATA,
      });
      // The local person's own photo is a phone-only file ref, unloadable on web.
      const peopleById = new Map([
        ['p1', makePerson('p1', 'Vera Rubin', { photoUri: 'contact-avatars/p1.png' })],
      ]);

      expect(pooledContributionPhoto(contribution, peopleById)).toBe(DATA);
    });
  });
});

describe('sortPooledContributions', () => {
  const DATA = 'data:image/jpeg;base64,AAAA';

  it('should return a copy unchanged for fewer than two contributions', () => {
    const one = [makePooled('sc-1:me:a', 'Ada')];

    const sorted = sortPooledContributions(one, { field: 'name', direction: 'asc' });

    expect(sorted).not.toBe(one);
    expect(sorted.map((c) => c.name)).toEqual(['Ada']);
  });

  it('should order pooled contributions A–Z (and Z–A) by name', () => {
    const roster = [
      makePooled('sc-1:me:c', 'Charlie'),
      makePooled('sc-1:me:a', 'ada'),
      makePooled('sc-1:me:b', 'Bob'),
    ];

    expect(sortPooledContributions(roster, { field: 'name', direction: 'asc' }).map((c) => c.name)).toEqual([
      'ada',
      'Bob',
      'Charlie',
    ]);
    expect(sortPooledContributions(roster, { field: 'name', direction: 'desc' }).map((c) => c.name)).toEqual([
      'Charlie',
      'Bob',
      'ada',
    ]);
  });

  it('should group pooled contributions with a displayable photo first under Has photo', () => {
    const roster = [
      makePooled('sc-1:me:z', 'Zed'),
      makePooled('sc-1:me:a', 'Ada', { photoThumb: DATA }),
      makePooled('sc-1:me:m', 'Mo'),
    ];

    const sorted = sortPooledContributions(roster, { field: 'photo', direction: 'asc' });

    // Ada (loadable data: thumb) leads; the initials-only pair trail A–Z.
    expect(sorted.map((c) => c.name)).toEqual(['Ada', 'Mo', 'Zed']);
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
