/// <reference types="jest" />
import {
  type CircleSort,
  type SortablePerson,
  sortCircleMembers,
} from './circle-member-sort';
import { createCircleSortCache, sortCircleMembersCached } from './circle-sort-cache';

// A person carrying everything all three sort fields read, so a single builder
// covers name / recent / photo cases.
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

const ids = (people: readonly SortablePerson[]): string[] => people.map((p) => p.id);

// A COUNTING display-name formatter — a direct proxy for "did a full re-sort run".
// A full sort now precomputes each member's display name ONCE up front (the
// Schwartzian transform in `sortCircleMembers`), so it calls this EXACTLY
// `members.length` times — O(n), not the old O(n log n). An incremental fold of a
// single row calls it only O(log n) times (the one inserted row's binary search),
// and a pure relink/removal calls it ZERO times. This is how the tests prove a
// single circle change does NOT re-sort the whole circle.
function countingGetName(): { getName: (p: SortablePerson) => string; calls: () => number } {
  let n = 0;
  return {
    getName: (p) => {
      n += 1;
      return p.name;
    },
    calls: () => n,
  };
}

// Deterministic pseudo-random name generator so a "large circle" test is stable.
function makeLargeCircle(size: number): SortablePerson[] {
  const out: SortablePerson[] = [];
  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < size; i += 1) {
    const first = String.fromCharCode(65 + Math.floor(rand() * 26));
    const rest = String.fromCharCode(97 + Math.floor(rand() * 26)).repeat(1 + Math.floor(rand() * 6));
    out.push(
      person(`p${i}`, `${first}${rest} ${Math.floor(rand() * 1000)}`, {
        lastContactAt: Math.floor(rand() * 1_000_000),
        hasRealContact: rand() > 0.3,
        photoUri: rand() > 0.5 ? `https://cdn/${i}.png` : undefined,
      }),
    );
  }
  return out;
}

const NAME_ASC: CircleSort = { field: 'name', direction: 'asc' };

describe('circle-sort-cache', () => {
  describe('correctness — cached order always equals a fresh full sort', () => {
    const cases: { label: string; sort: CircleSort }[] = [
      { label: 'name asc', sort: { field: 'name', direction: 'asc' } },
      { label: 'name desc', sort: { field: 'name', direction: 'desc' } },
      { label: 'recent desc', sort: { field: 'recent', direction: 'desc' } },
      { label: 'recent asc', sort: { field: 'recent', direction: 'asc' } },
      { label: 'photo asc', sort: { field: 'photo', direction: 'asc' } },
      { label: 'photo desc', sort: { field: 'photo', direction: 'desc' } },
    ];

    it.each(cases)('matches a full sort across add/remove/re-key mutations ($label)', ({ sort }) => {
      const cache = createCircleSortCache();
      const nameKey = {};
      let members = makeLargeCircle(400);

      const expectMatches = (): void => {
        const cached = sortCircleMembersCached(cache, 'network', members, sort, (p) => p.name, nameKey);
        const full = sortCircleMembers(members, sort, (p) => p.name);
        expect(ids(cached)).toEqual(ids(full));
      };

      // Cold cache → full sort.
      expectMatches();
      // Add one person.
      members = [...members, person('added-1', 'Aaron Newman', { hasRealContact: true, lastContactAt: 500 })];
      expectMatches();
      // Remove two people.
      members = members.filter((p) => p.id !== 'p10' && p.id !== 'p200');
      expectMatches();
      // Re-key one person (rename → new object, new sort key).
      members = members.map((p) => (p.id === 'p5' ? { ...p, name: 'Zzz Last' } : p));
      expectMatches();
      // Change a recency/photo signal on one person (matters for recent/photo).
      members = members.map((p) =>
        p.id === 'p7' ? { ...p, lastContactAt: 999_999, hasRealContact: true, photoUri: 'https://cdn/new.png' } : p,
      );
      expectMatches();
    });
  });

  describe('a single circle change does NOT re-sort the whole circle', () => {
    it('folds one added row with O(log n) comparator calls, not O(n log n)', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(2000);

      const first = countingGetName();
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, first.getName, nameKey);
      const fullSortCalls = first.calls();

      // A full sort precomputes each of the 2000 display names exactly once (O(n)).
      expect(fullSortCalls).toBe(2000);

      // One person moves INTO this circle (mirrors an undo returning a card).
      const afterAdd = [...members, person('added', 'Middle Name', { hasRealContact: true, lastContactAt: 42 })];
      const second = countingGetName();
      const folded = sortCircleMembersCached(cache, 'network', afterAdd, NAME_ASC, second.getName, nameKey);

      // The fold touched the comparator only for the ONE inserted row's binary
      // search — a tiny fraction of a full re-sort — proving no full re-sort ran.
      expect(second.calls()).toBeLessThan(64);
      expect(second.calls() * 50).toBeLessThan(fullSortCalls);

      // …and the result is still exactly a full sort's order.
      expect(ids(folded)).toEqual(ids(sortCircleMembers(afterAdd, NAME_ASC, (p) => p.name)));
    });

    it('folds one removed row (a swipe out) without a full re-sort', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(2000);
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);

      const afterRemove = members.filter((p) => p.id !== 'p1000');
      const spy = countingGetName();
      const folded = sortCircleMembersCached(cache, 'network', afterRemove, NAME_ASC, spy.getName, nameKey);

      // Removal is a linear filter — no comparator calls at all.
      expect(spy.calls()).toBe(0);
      expect(ids(folded)).toEqual(ids(sortCircleMembers(afterRemove, NAME_ASC, (p) => p.name)));
    });
  });

  describe('cold-start reload cascade — fresh refs, unchanged sort keys', () => {
    it('reuses the cached order with ZERO Intl work when a reload only swaps references', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(2000);
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);

      // Simulate a maintenance-job reload: EVERY person is a brand-new object with
      // identical sort-relevant fields (name/recency/photo), as a full `listPeople`
      // re-scan produces when nothing the sort reads actually changed.
      const reloaded = members.map((p) => ({ ...p }));
      const spy = countingGetName();
      const folded = sortCircleMembersCached(cache, 'network', reloaded, NAME_ASC, spy.getName, nameKey);

      // No re-sort: the order is preserved and only references were relinked.
      expect(spy.calls()).toBe(0);
      expect(ids(folded)).toEqual(ids(sortCircleMembers(members, NAME_ASC, (p) => p.name)));
      // The returned array carries the FRESH object references (so cards reflect
      // any non-sort field the reload changed), not the stale ones.
      const byId = new Map(reloaded.map((p) => [p.id, p]));
      expect(folded.every((p) => p === byId.get(p.id))).toBe(true);
    });

    it('returns the SAME array reference when literally nothing changed', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(500);
      const firstOut = sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);
      const secondOut = sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);
      expect(secondOut).toBe(firstOut);
    });
  });

  describe('cache invalidation', () => {
    it('does a full re-sort when the sort mode changes', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(1000);
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);

      const spy = countingGetName();
      const resorted = sortCircleMembersCached(
        cache,
        'network',
        members,
        { field: 'recent', direction: 'desc' },
        spy.getName,
        nameKey,
      );
      // A genuine sort-mode change must re-sort — a full sort precomputes each of
      // the 1000 display names exactly once (O(n)), unlike a near-free fold…
      expect(spy.calls()).toBe(1000);
      // …to the correct new order.
      expect(ids(resorted)).toEqual(
        ids(sortCircleMembers(members, { field: 'recent', direction: 'desc' }, (p) => p.name)),
      );
    });

    it('does a full re-sort when the name-order token changes', () => {
      const cache = createCircleSortCache();
      const members = makeLargeCircle(1000);
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, { first: 'last' });

      const spy = countingGetName();
      // A new nameKey identity models flipping the name-order preference.
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, spy.getName, { last: 'first' });
      // Full re-sort → each of the 1000 display names precomputed exactly once.
      expect(spy.calls()).toBe(1000);
    });

    it('falls back to a full sort when a large fraction of rows changed', () => {
      const cache = createCircleSortCache();
      const nameKey = {};
      const members = makeLargeCircle(1000);
      sortCircleMembersCached(cache, 'network', members, NAME_ASC, (p) => p.name, nameKey);

      // Rename half the circle — folding 500 inserts would cost more than one
      // full sort, so the cache must fall back and still return the right order.
      const churned = members.map((p, i) => (i % 2 === 0 ? { ...p, name: `Renamed ${i}` } : p));
      const spy = countingGetName();
      const out = sortCircleMembersCached(cache, 'network', churned, NAME_ASC, spy.getName, nameKey);
      // Fell back to a full sort → each of the 1000 display names precomputed once.
      expect(spy.calls()).toBe(1000);
      expect(ids(out)).toEqual(ids(sortCircleMembers(churned, NAME_ASC, (p) => p.name)));
    });
  });
});
