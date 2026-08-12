/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  type CircleSort,
  circleMemberComparator,
  CIRCLE_SORT_OPTIONS,
  circleSortLabel,
  cycleCircleSort,
  DEFAULT_CIRCLE_SORT,
  defaultDirectionFor,
  isDefaultCircleSort,
  parseCircleSort,
  serializeCircleSort,
  sortCircleMembers,
  sortDirectionArrow,
  type SortablePerson,
} from './circle-member-sort';

const person = (
  id: string,
  name: string,
  extra: Partial<SortablePerson> = {},
): SortablePerson => ({
  id,
  name,
  lastContactAt: 0,
  hasRealContact: false,
  ...extra,
});

const names = (people: SortablePerson[]): string[] => people.map((p) => p.name);
const getName = (p: SortablePerson): string => p.name;

describe('circle-member-sort', () => {
  describe('defaults + helpers', () => {
    it('should default to name ascending (today\u2019s untouched order)', () => {
      const isDefault = isDefaultCircleSort(DEFAULT_CIRCLE_SORT);

      expect(DEFAULT_CIRCLE_SORT).toEqual({ field: 'name', direction: 'asc' });
      expect(isDefault).toBe(true);
    });

    it('should pick a sensible default direction per field (name/photo asc, recent desc)', () => {
      const nameDir = defaultDirectionFor('name');
      const recentDir = defaultDirectionFor('recent');
      const photoDir = defaultDirectionFor('photo');

      expect(nameDir).toBe('asc');
      expect(recentDir).toBe('desc');
      expect(photoDir).toBe('asc');
    });

    it('should expose the dropdown options + labels in order', () => {
      const fields = CIRCLE_SORT_OPTIONS.map((option) => option.field);
      const labels = CIRCLE_SORT_OPTIONS.map((option) => option.label);

      expect(fields).toEqual(['name', 'recent', 'photo']);
      expect(labels).toEqual(['A\u2013Z', 'Last contacted', 'Has photo']);
      expect(circleSortLabel('photo')).toBe('Has photo');
      expect(circleSortLabel('name')).toBe('A\u2013Z');
    });

    it('should toggle direction when re-tapping the active field, else switch at the field default', () => {
      const flipped = cycleCircleSort({ field: 'name', direction: 'asc' }, 'name');
      const switched = cycleCircleSort({ field: 'name', direction: 'asc' }, 'recent');
      const flippedBack = cycleCircleSort({ field: 'recent', direction: 'desc' }, 'recent');

      expect(flipped).toEqual({ field: 'name', direction: 'desc' });
      expect(switched).toEqual({ field: 'recent', direction: 'desc' });
      expect(flippedBack).toEqual({ field: 'recent', direction: 'asc' });
    });

    it('should map direction to an arrow glyph', () => {
      const up = sortDirectionArrow('asc');
      const down = sortDirectionArrow('desc');

      expect(up).toBe('\u2191');
      expect(down).toBe('\u2193');
    });
  });

  describe('sort by name', () => {
    it('should order A\u2013Z ascending (case-insensitive) within the circle', () => {
      const people = [person('3', 'charlie'), person('1', 'Ada'), person('2', 'bob')];

      const sorted = sortCircleMembers(people, { field: 'name', direction: 'asc' }, getName);

      expect(names(sorted)).toEqual(['Ada', 'bob', 'charlie']);
    });

    it('should reverse to Z\u2013A when descending', () => {
      const people = [person('1', 'Ada'), person('2', 'bob'), person('3', 'charlie')];

      const sorted = sortCircleMembers(people, { field: 'name', direction: 'desc' }, getName);

      expect(names(sorted)).toEqual(['charlie', 'bob', 'Ada']);
    });

    it('should not mutate the input array', () => {
      const people = [person('2', 'bob'), person('1', 'Ada')];
      const originalOrder = names(people);

      sortCircleMembers(people, { field: 'name', direction: 'asc' }, getName);

      expect(names(people)).toEqual(originalOrder);
    });

    // Guards the perf refactor that swapped the per-call `localeCompare` for one
    // shared, module-level `Intl.Collator`: the order must stay byte-identical to
    // the old case- and diacritic-insensitive (`sensitivity: 'base'`) comparison.
    it('should keep case- and diacritic-insensitive order via the shared collator', () => {
      const people = [
        person('4', 'Zoe'),
        person('1', 'ana'),
        person('3', 'Bob'),
        person('2', 'Ána'),
        person('5', 'bob'),
      ];

      const sorted = sortCircleMembers(people, { field: 'name', direction: 'asc' }, getName);

      // "ana"/"Ána" collate equal under base sensitivity, so the id tiebreak (1 < 2)
      // keeps them adjacent and ahead of the "Bob"/"bob" pair, then Zoe.
      expect(names(sorted)).toEqual(['ana', 'Ána', 'Bob', 'bob', 'Zoe']);
    });
  });

  describe('sort by last contacted', () => {
    it('should order most-recent-first by default (desc), placeholder-only people last', () => {
      const people = [
        person('a', 'Ada', { hasRealContact: true, lastContactAt: 1_000 }),
        person('b', 'Bob', { hasRealContact: true, lastContactAt: 3_000 }),
        person('c', 'Cy', { hasRealContact: true, lastContactAt: 2_000 }),
        person('z', 'Zoe', { hasRealContact: false, lastContactAt: 9_999 }),
      ];

      const sorted = sortCircleMembers(people, { field: 'recent', direction: 'desc' }, getName);

      // Real anchors newest→oldest, then the never-really-contacted person last
      // even though its placeholder stamp is the largest number.
      expect(names(sorted)).toEqual(['Bob', 'Cy', 'Ada', 'Zoe']);
    });

    it('should order oldest-first when ascending, still trailing missing values', () => {
      const people = [
        person('a', 'Ada', { hasRealContact: true, lastContactAt: 1_000 }),
        person('b', 'Bob', { hasRealContact: true, lastContactAt: 3_000 }),
        person('z', 'Zoe', { hasRealContact: false, lastContactAt: 9_999 }),
      ];

      const sorted = sortCircleMembers(people, { field: 'recent', direction: 'asc' }, getName);

      expect(names(sorted)).toEqual(['Ada', 'Bob', 'Zoe']);
    });

    it('should round-trip through serialize/parse and reject malformed prefs', () => {
      const recent = serializeCircleSort({ field: 'recent', direction: 'asc' });
      const parsedRecent = parseCircleSort(recent);
      const parsedBad = parseCircleSort('garbage');
      const parsedEmpty = parseCircleSort(undefined);

      expect(recent).toBe('recent:asc');
      expect(parsedRecent).toEqual({ field: 'recent', direction: 'asc' });
      expect(parsedBad).toEqual(DEFAULT_CIRCLE_SORT);
      expect(parsedEmpty).toEqual(DEFAULT_CIRCLE_SORT);
    });

    it('should break ties (and order all-missing) by name A\u2013Z', () => {
      const people = [
        person('c', 'Cara', { hasRealContact: true, lastContactAt: 5_000 }),
        person('a', 'Anna', { hasRealContact: true, lastContactAt: 5_000 }),
        person('z', 'Zed', { hasRealContact: false }),
        person('m', 'Mo', { hasRealContact: false }),
      ];

      const sorted = sortCircleMembers(people, { field: 'recent', direction: 'desc' }, getName);

      expect(names(sorted)).toEqual(['Anna', 'Cara', 'Mo', 'Zed']);
    });
  });

  describe('sort by photo', () => {
    it('should group people WITH a photo first (asc), A\u2013Z within each group', () => {
      const people = [
        person('1', 'Zoe', { photoUri: 'file://zoe.jpg' }),
        person('2', 'Bob'),
        person('3', 'Ada', { photoUri: 'data:image/png;base64,xxx' }),
        person('4', 'Cy'),
      ];

      const sorted = sortCircleMembers(people, { field: 'photo', direction: 'asc' }, getName);

      // Ada + Zoe have photos (A\u2013Z), then Bob + Cy on initials (A\u2013Z).
      expect(names(sorted)).toEqual(['Ada', 'Zoe', 'Bob', 'Cy']);
    });

    it('should lead with the NO-photo group when descending, still A\u2013Z within groups', () => {
      const people = [
        person('1', 'Zoe', { photoUri: 'file://zoe.jpg' }),
        person('2', 'Bob'),
        person('3', 'Ada', { photoUri: 'data:image/png;base64,xxx' }),
        person('4', 'Cy'),
      ];

      const sorted = sortCircleMembers(people, { field: 'photo', direction: 'desc' }, getName);

      // No-photo group first (Bob, Cy A\u2013Z), then the photo group (Ada, Zoe A\u2013Z).
      expect(names(sorted)).toEqual(['Bob', 'Cy', 'Ada', 'Zoe']);
    });

    it('should treat an empty-string photoUri as NO photo', () => {
      const people = [
        person('1', 'Ada', { photoUri: '' }),
        person('2', 'Bob', { photoUri: 'file://bob.jpg' }),
      ];

      const sorted = sortCircleMembers(people, { field: 'photo', direction: 'asc' }, getName);

      expect(names(sorted)).toEqual(['Bob', 'Ada']);
    });

    it('should round-trip a photo sort through serialize/parse', () => {
      const serialized = serializeCircleSort({ field: 'photo', direction: 'asc' });
      const parsed = parseCircleSort(serialized);
      const parsedDesc = parseCircleSort('photo:desc');
      const parsedUnknownField = parseCircleSort('nickname:asc');

      expect(serialized).toBe('photo:asc');
      expect(parsed).toEqual({ field: 'photo', direction: 'asc' });
      expect(parsedDesc).toEqual({ field: 'photo', direction: 'desc' });
      expect(parsedUnknownField).toEqual(DEFAULT_CIRCLE_SORT);
    });
  });

  // The cold-start perf refactor made `sortCircleMembers` precompute each member's
  // display name once (decorate–sort–undecorate) instead of calling `getName` twice
  // per comparison. The order MUST stay identical to sorting the raw members with
  // the very same comparator (which recomputes `getName` per call) — that byte-for-
  // byte equivalence is the whole safety guarantee, so assert it directly across a
  // larger randomized set, a non-trivial formatter, and every sort field/direction.
  describe('order equivalence — precomputed display name matches the raw comparator', () => {
    // A stand-in display-name formatter with real per-call cost/transform (upper +
    // token reorder), so a bug that used the raw name instead of the formatted one
    // would change the order and fail here.
    const formatName = (name: string): string => {
      const parts = name.trim().split(/\s+/);
      const reordered = parts.length > 1 ? [parts[parts.length - 1], ...parts.slice(0, -1)] : parts;
      return reordered.join(' ').toUpperCase();
    };

    // Deterministic pseudo-random dataset (fixed seed) with duplicate names,
    // mixed case/diacritics, photo/no-photo, and real/placeholder recency.
    const makeDataset = (): SortablePerson[] => {
      let seed = 12345;
      const rand = (): number => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      const first = ['Ada', 'ana', 'Áng', 'Bob', 'bob', 'Cy', 'Zoe', 'mia', 'Mía', 'Ravi'];
      const last = ['Lee', 'lee', 'Ng', 'Ørsted', 'Smith', 'smith', 'Zhao'];
      const people: SortablePerson[] = [];
      for (let i = 0; i < 300; i += 1) {
        const name = `${first[Math.floor(rand() * first.length)]} ${last[Math.floor(rand() * last.length)]}`;
        const hasReal = rand() > 0.4;
        people.push({
          id: `p${i.toString().padStart(3, '0')}`,
          name,
          lastContactAt: hasReal ? Math.floor(rand() * 5) * 1000 : 0,
          hasRealContact: hasReal,
          photoUri: rand() > 0.5 ? `file://${i}.jpg` : undefined,
        });
      }
      return people;
    };

    const fields: CircleSort['field'][] = ['name', 'recent', 'photo'];
    const directions: CircleSort['direction'][] = ['asc', 'desc'];

    it.each(
      fields.flatMap((field) => directions.map((direction) => ({ field, direction }))),
    )('should match the raw comparator for $field/$direction', (sort) => {
      const people = makeDataset();
      const viaHelper = sortCircleMembers(people, sort, (p) => formatName(p.name));
      const viaRaw = [...people].sort(circleMemberComparator(sort, (p) => formatName(p.name)));

      expect(viaHelper.map((p) => p.id)).toEqual(viaRaw.map((p) => p.id));
    });
  });

  // "Has photo" must mean "will actually DISPLAY a photo on this surface", not
  // merely "the string is non-empty" — otherwise a phone-only `contact-avatars/…`
  // file reference (unloadable on desktop web) would group UNDER "Has photo" yet
  // render initials. Keying the group on `resolveStoredPhotoUri` closes that gap.
  describe('sort by photo — grouped on loadability (desktop web)', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
      (Platform as { OS: string }).OS = 'web';
    });

    afterEach(() => {
      (Platform as { OS: string }).OS = originalOS;
    });

    it('should NOT count an unloadable file reference as Has photo on web', () => {
      const people = [
        // A phone-only on-disk ref: non-empty, but the browser can't load it.
        person('1', 'Ada', { photoUri: 'contact-avatars/ada.png' }),
        // A self-contained inline image: loadable everywhere.
        person('2', 'Bob', { photoUri: 'data:image/png;base64,xxx' }),
      ];

      const sorted = sortCircleMembers(people, { field: 'photo', direction: 'asc' }, getName);

      // Only Bob truly has a displayable photo, so he leads; Ada sinks to the
      // no-photo group even though her `photoUri` string is non-empty.
      expect(names(sorted)).toEqual(['Bob', 'Ada']);
    });

    it('should count a remote http(s) url and a data: uri as Has photo on web', () => {
      const people = [
        person('1', 'Cy'),
        person('2', 'Ada', { photoUri: 'https://cdn.example/a.png' }),
        person('3', 'Bob', { photoUri: 'data:image/png;base64,xxx' }),
      ];

      const sorted = sortCircleMembers(people, { field: 'photo', direction: 'asc' }, getName);

      // Both loadable-photo people lead (A–Z), the initials-only person trails.
      expect(names(sorted)).toEqual(['Ada', 'Bob', 'Cy']);
    });
  });
});
