/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';

import {
  COLUMN_GROUPS_STORAGE_KEY,
  computeColumnSlots,
  groupColumns,
  normalizeColumnGroups,
  parseColumnGroups,
  sanitizeColumnGroups,
  serializeColumnGroups,
  splitColumn,
} from './circle-column-groups';

const k = (...keys: string[]): CircleKey[] => keys as CircleKey[];

describe('circle-column-groups', () => {
  describe('normalizeColumnGroups', () => {
    it('should drop single-key groups and de-duplicate within a group', () => {
      const normalized = normalizeColumnGroups([k('inner', 'inner', 'close'), k('network')]);

      expect(normalized).toEqual([k('inner', 'close')]);
    });

    it('should keep each key in only the first group that claims it', () => {
      const normalized = normalizeColumnGroups([k('inner', 'close'), k('close', 'network')]);

      expect(normalized).toEqual([k('inner', 'close')]);
    });
  });

  describe('sanitizeColumnGroups', () => {
    it('should ignore stale keys that are no longer valid circles', () => {
      const sanitized = sanitizeColumnGroups([k('inner', 'ghost', 'close')], k('inner', 'close', 'network'));

      expect(sanitized).toEqual([k('inner', 'close')]);
    });

    it('should dissolve a group left with fewer than two valid keys', () => {
      const sanitized = sanitizeColumnGroups([k('inner', 'ghost')], k('inner', 'close'));

      expect(sanitized).toEqual([]);
    });
  });

  describe('groupColumns', () => {
    it('should start a new group when the target is standalone', () => {
      const grouped = groupColumns([], 'close', 'inner');

      expect(grouped).toEqual([k('inner', 'close')]);
    });

    it('should append the source into the target existing group', () => {
      const grouped = groupColumns([k('inner', 'close')], 'network', 'inner');

      expect(grouped).toEqual([k('inner', 'close', 'network')]);
    });

    it('should move the source out of its previous group before regrouping', () => {
      const grouped = groupColumns([k('inner', 'close'), k('network', 'new')], 'close', 'network');

      // 'close' leaves the (inner, close) group — which dissolves to a single
      // 'inner' — and joins the (network, new) group.
      expect(grouped).toEqual([k('network', 'new', 'close')]);
    });

    it('should be a no-op when grouping a key with itself', () => {
      const grouped = groupColumns([k('inner', 'close')], 'inner', 'inner');

      expect(grouped).toEqual([k('inner', 'close')]);
    });
  });

  describe('splitColumn', () => {
    it('should remove a key from its group and dissolve a now-single group', () => {
      const split = splitColumn([k('inner', 'close')], 'close');

      expect(split).toEqual([]);
    });

    it('should keep the remaining pair when splitting one of three', () => {
      const split = splitColumn([k('inner', 'close', 'network')], 'close');

      expect(split).toEqual([k('inner', 'network')]);
    });
  });

  describe('serialize / parse round-trip', () => {
    it('should round-trip a grouping through localStorage string form', () => {
      const groups = [k('inner', 'close')];
      const raw = serializeColumnGroups(groups);

      const parsed = parseColumnGroups(raw, k('inner', 'close', 'network'));

      expect(parsed).toEqual(groups);
    });

    it('should return an empty grouping for missing / malformed / non-array payloads', () => {
      const valid = k('inner', 'close');

      const missing = parseColumnGroups(null, valid);
      const malformed = parseColumnGroups('{not json', valid);
      const notArray = parseColumnGroups('{"inner":"close"}', valid);

      expect(missing).toEqual([]);
      expect(malformed).toEqual([]);
      expect(notArray).toEqual([]);
    });

    it('should prune stale keys when parsing a stored grouping', () => {
      const parsed = parseColumnGroups(JSON.stringify([['inner', 'ghost', 'close']]), k('inner', 'close'));

      expect(parsed).toEqual([k('inner', 'close')]);
    });

    it('should expose a stable, namespaced storage key', () => {
      expect(COLUMN_GROUPS_STORAGE_KEY).toBe('dunbar.circles.columnGroups');
    });
  });

  describe('computeColumnSlots', () => {
    it('should render every circle as its own slot when there are no groups', () => {
      const slots = computeColumnSlots(k('new', 'inner', 'close', 'network'), []);

      expect(slots).toEqual([k('new'), k('inner'), k('close'), k('network')]);
    });

    it('should collapse a grouped pair into a single slot at the first member position', () => {
      const slots = computeColumnSlots(k('new', 'inner', 'close', 'network'), [k('inner', 'network')]);

      // The (inner, network) slot appears where 'inner' sits, members ordered by
      // the board `order`, and 'network' no longer emits its own slot.
      expect(slots).toEqual([k('new'), k('inner', 'network'), k('close')]);
    });

    it('should ignore stale group keys not present in order', () => {
      const slots = computeColumnSlots(k('inner', 'close'), [k('inner', 'ghost')]);

      // Only 'inner' is visible from that group → it degrades to a plain column.
      expect(slots).toEqual([k('inner'), k('close')]);
    });
  });
});
