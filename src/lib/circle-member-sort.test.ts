/// <reference types="jest" />
import {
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
});
