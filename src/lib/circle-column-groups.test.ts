/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';

import {
  COLUMN_GROUPS_STORAGE_KEY,
  computeColumnSlots,
  DEFAULT_YOU_DOCK_KEY,
  defaultYouDockGroups,
  dockSelfIntoInner,
  groupColumns,
  normalizeColumnGroups,
  parseColumnGroups,
  sanitizeColumnGroups,
  SELF_COLUMN_KEY,
  serializeColumnGroups,
  splitColumn,
  YOU_DOCK_INIT_STORAGE_KEY,
  YOU_DOCK_MIGRATION_V2_STORAGE_KEY,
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

  // The reserved "You" column (SELF_COLUMN_KEY) participates in the same grouping
  // model as any circle, with two extra guarantees: it always renders FIRST
  // within its slot (pinned top), and a one-time default seed docks it into Inner.
  describe('"You" column (SELF_COLUMN_KEY) docking', () => {
    it('should expose the reserved self key, default dock key, and init marker as stable constants', () => {
      expect(SELF_COLUMN_KEY).toBe('you');
      expect(DEFAULT_YOU_DOCK_KEY).toBe('inner');
      expect(YOU_DOCK_INIT_STORAGE_KEY).toBe('dunbar.circles.youDockInitialized');
      expect(YOU_DOCK_MIGRATION_V2_STORAGE_KEY).toBe('dunbar.circles.youDockMigratedV2');
    });

    it('should seed a {You + Inner} default group when Inner exists (You pinned first)', () => {
      const seeded = defaultYouDockGroups(k('new', 'inner', 'close', 'network'));

      expect(seeded).toEqual([[SELF_COLUMN_KEY, 'inner']]);
    });

    it('should seed NOTHING (You stays standalone) when there is no Inner circle to dock into', () => {
      const seeded = defaultYouDockGroups(k('close', 'friends', 'network'));

      expect(seeded).toEqual([]);
    });

    it('should render the You column standalone (leading) when it is not grouped', () => {
      const slots = computeColumnSlots(k(SELF_COLUMN_KEY, 'inner', 'close'), []);

      expect(slots).toEqual([k(SELF_COLUMN_KEY), k('inner'), k('close')]);
    });

    it('should dock You into Inner as a single LEADING slot with You pinned on top', () => {
      const slots = computeColumnSlots(
        k(SELF_COLUMN_KEY, 'new', 'inner', 'close', 'network'),
        [k(SELF_COLUMN_KEY, 'inner')],
      );

      // The You+Inner slot leads (You's position), You pinned first, and neither
      // 'new' nor the other rings are disturbed.
      expect(slots).toEqual([k(SELF_COLUMN_KEY, 'inner'), k('new'), k('close'), k('network')]);
    });

    it('should pin You FIRST even when it was stored last in the group', () => {
      const slots = computeColumnSlots(k(SELF_COLUMN_KEY, 'inner'), [k('inner', SELF_COLUMN_KEY)]);

      expect(slots).toEqual([k(SELF_COLUMN_KEY, 'inner')]);
    });

    it('should keep You pinned first even when the group later gains more columns', () => {
      const slots = computeColumnSlots(
        k(SELF_COLUMN_KEY, 'inner', 'close'),
        [k('inner', 'close', SELF_COLUMN_KEY)],
      );

      expect(slots).toEqual([k(SELF_COLUMN_KEY, 'inner', 'close')]);
    });

    it('should group and split You like any other column (split dissolves a now-single group)', () => {
      const grouped = groupColumns([], SELF_COLUMN_KEY, 'inner');
      expect(grouped).toEqual([k('inner', SELF_COLUMN_KEY)]);

      const split = splitColumn(grouped, SELF_COLUMN_KEY);
      expect(split).toEqual([]);
    });

    it('should undock You from a 3-way group WITHOUT corrupting the remaining pair', () => {
      const split = splitColumn([k(SELF_COLUMN_KEY, 'inner', 'close')], SELF_COLUMN_KEY);

      expect(split).toEqual([k('inner', 'close')]);
    });
  });

  // The one-time migration that docks "You" into Inner for devices that ALREADY
  // have a stored grouping (existing users who have been merging / splitting).
  describe('dockSelfIntoInner', () => {
    it('should create a [you, inner] group when Inner is a standalone column', () => {
      const docked = dockSelfIntoInner([], k('new', 'inner', 'close', 'network'));

      expect(docked).toEqual([k(SELF_COLUMN_KEY, 'inner')]);
    });

    it('should have You join the existing group when Inner is already grouped with another circle', () => {
      const docked = dockSelfIntoInner([k('inner', 'close')], k('new', 'inner', 'close', 'network'));

      expect(docked).toEqual([k(SELF_COLUMN_KEY, 'inner', 'close')]);
    });

    it('should be a no-op when You is already present in a group (idempotent)', () => {
      const existing = [k(SELF_COLUMN_KEY, 'inner'), k('close', 'network')];

      const docked = dockSelfIntoInner(existing, k('inner', 'close', 'network'));

      expect(docked).toEqual(existing);
    });

    it('should preserve all other groups untouched while docking You into Inner', () => {
      const docked = dockSelfIntoInner([k('close', 'network'), k('inner', 'friends')], k('inner', 'close', 'network', 'friends'));

      expect(docked).toEqual([k('close', 'network'), k(SELF_COLUMN_KEY, 'inner', 'friends')]);
    });

    it('should leave the grouping unchanged when there is no Inner ring to dock into', () => {
      const existing = [k('close', 'network')];

      const docked = dockSelfIntoInner(existing, k('close', 'friends', 'network'));

      expect(docked).toEqual(existing);
    });
  });
});
