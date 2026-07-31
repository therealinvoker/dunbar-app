/**
 * Circle "column grouping" — a PURELY VISUAL, DESKTOP/WEB-ONLY layout preference.
 *
 * On the desktop/web Circles board each circle tier renders as its own column.
 * A user can drag one column's header onto another so the two circles SHARE a
 * single column slot (stacked vertically, each keeping its own header + list),
 * and split them back apart again. This module owns the pure, side-effect-free
 * model for that grouping: normalizing, (de)serializing, mutating, and turning
 * the `order` + groups into the ordered list of column SLOTS the board renders.
 *
 * IMPORTANT: this is layout ONLY. It NEVER merges circles, moves people between
 * circles, or changes any circle assignment. The grouping is persisted solely in
 * the web view's `localStorage` (see `COLUMN_GROUPS_STORAGE_KEY`) — it is NEVER
 * written to the synced SQLite database and NEVER syncs to the phone. There is no
 * I/O here: the board reads/writes localStorage and hands the raw string in/out
 * of `parseColumnGroups` / `serializeColumnGroups`, keeping this file testable
 * and free of DOM dependencies.
 */

import type { CircleKey } from '@/constants/theme';

/**
 * localStorage key holding the desktop/web-only column grouping. Deliberately
 * namespaced under `dunbar.circles.*`. This value NEVER touches the synced DB.
 */
export const COLUMN_GROUPS_STORAGE_KEY = 'dunbar.circles.columnGroups';

/**
 * One-time init marker (localStorage) recording that the default "dock You into
 * Inner" seed has already been applied for this device. Once set, the stored
 * grouping is ALWAYS respected verbatim — so a user who SPLITS You back out
 * keeps that split across reloads and the seed never re-docks them.
 */
export const YOU_DOCK_INIT_STORAGE_KEY = 'dunbar.circles.youDockInitialized';

/**
 * VERSIONED one-time marker (localStorage) for the "dock You into Inner even
 * when a stored grouping already exists" migration. Deliberately SEPARATE from
 * the legacy {@link YOU_DOCK_INIT_STORAGE_KEY}: an earlier build consumed that
 * legacy marker (set it to '1') on devices with saved groups WITHOUT ever
 * docking You, so gating the migration on the legacy marker would skip exactly
 * the users who need it. This fresh key lets the `dockSelfIntoInner` migration
 * run exactly once regardless of the legacy marker's state; once set, the
 * stored grouping is always respected verbatim (a later manual SPLIT persists).
 */
export const YOU_DOCK_MIGRATION_V2_STORAGE_KEY = 'dunbar.circles.youDockMigratedV2';

/**
 * Reserved, synthetic column id for the fixed leading "You" column. It is NOT a
 * real circle key (never a value in `people.circle`, never in the circle
 * registry / `order` / `moveTargets`) — it exists ONLY so the purely-visual
 * column grouping can dock the "You" column into a circle's slot. Kept distinct
 * from every real key so it can never collide with a user-created circle.
 */
export const SELF_COLUMN_KEY = 'you' as CircleKey;

/**
 * The circle key the "You" column docks into BY DEFAULT — the "Inner" ring,
 * resolved by its STABLE registry key (never its display label, which the user
 * can rename). See `CircleColors.inner` in `@/constants/theme`.
 */
export const DEFAULT_YOU_DOCK_KEY = 'inner' as CircleKey;

/** An ordered set of circle keys that share one visual column slot (2+ keys). */
export type ColumnGroup = CircleKey[];

/**
 * Move the reserved `SELF_COLUMN_KEY` to the FRONT of a slot's member list so
 * the "You" column always renders FIRST (pinned top) within any group it joins,
 * regardless of the order the keys were stored in. A no-op when "You" is absent
 * or already leading.
 */
function pinSelfFirst(members: readonly CircleKey[]): CircleKey[] {
  const idx = members.indexOf(SELF_COLUMN_KEY);
  if (idx <= 0) return [...members];
  return [SELF_COLUMN_KEY, ...members.slice(0, idx), ...members.slice(idx + 1)];
}

/**
 * The one-time DEFAULT grouping seed: dock the "You" column into the "Inner"
 * ring (You pinned first). Resolves "Inner" by its stable key (`DEFAULT_YOU_DOCK_KEY`),
 * NOT its label. Falls back GRACEFULLY when there is no Inner circle (custom
 * setups): returns an empty grouping so the "You" column simply stays standalone
 * (its own leading column) rather than docking into an arbitrary circle. Pure —
 * the board decides WHEN to apply it (guarded by the one-time init marker).
 */
export function defaultYouDockGroups(
  order: readonly CircleKey[],
  dockKey: CircleKey = DEFAULT_YOU_DOCK_KEY,
): ColumnGroup[] {
  return order.includes(dockKey) ? [[SELF_COLUMN_KEY, dockKey]] : [];
}

/**
 * One-time MIGRATION for devices that ALREADY have a stored grouping (from
 * merging/splitting circles before the "dock You into Inner" default existed):
 * dock the reserved `SELF_COLUMN_KEY` ("You") column into whatever slot holds
 * the "Inner" ring (resolved by its stable `DEFAULT_YOU_DOCK_KEY`, never its
 * label), WITHOUT disturbing any existing groupings. Pure — the board decides
 * WHEN to apply it (guarded by the one-time init marker), so a future manual
 * SPLIT of "You" is always respected.
 *
 * Behavior:
 * - If "You" is already present in any group, returns the (normalized) input
 *   unchanged — idempotent, so re-running can never double-dock.
 * - If there is no Inner ring in `order` (custom setups), returns the input
 *   unchanged so "You" simply stays a standalone leading column.
 * - If Inner already shares a slot with other circles, "You" joins that same
 *   group; if Inner is standalone, a fresh `[you, inner]` group is created.
 *   Every other group is preserved untouched. "You" is placed first in its
 *   slot for clarity; rendering pins it first regardless (see `pinSelfFirst`).
 */
export function dockSelfIntoInner(
  groups: readonly (readonly CircleKey[])[],
  order: readonly CircleKey[],
  dockKey: CircleKey = DEFAULT_YOU_DOCK_KEY,
): ColumnGroup[] {
  const normalized = normalizeColumnGroups(groups);
  if (normalized.some((group) => group.includes(SELF_COLUMN_KEY))) return normalized;
  if (!order.includes(dockKey)) return normalized;
  const dockGroupIndex = normalized.findIndex((group) => group.includes(dockKey));
  if (dockGroupIndex >= 0) {
    const next = normalized.map((group) => [...group]);
    next[dockGroupIndex] = [SELF_COLUMN_KEY, ...next[dockGroupIndex]];
    return normalizeColumnGroups(next);
  }
  return normalizeColumnGroups([...normalized.map((group) => [...group]), [SELF_COLUMN_KEY, dockKey]]);
}

/**
 * Normalize an arbitrary list of key-groups into the canonical form the board
 * relies on: each key appears in at most ONE group (first occurrence wins),
 * duplicates within a group are dropped, and any group left with fewer than two
 * keys is discarded (a single-key "group" is just an ordinary column). Order of
 * both the groups and the keys within each group is preserved.
 */
export function normalizeColumnGroups(
  groups: readonly (readonly CircleKey[])[],
): ColumnGroup[] {
  const claimed = new Set<CircleKey>();
  const out: ColumnGroup[] = [];
  for (const group of groups) {
    const cleaned: CircleKey[] = [];
    const localSeen = new Set<CircleKey>();
    for (const key of group) {
      if (claimed.has(key) || localSeen.has(key)) continue;
      localSeen.add(key);
      cleaned.push(key);
    }
    if (cleaned.length >= 2) {
      out.push(cleaned);
      for (const key of cleaned) claimed.add(key);
    }
  }
  return out;
}

/**
 * Drop any circle keys that are no longer valid (e.g. a saved grouping that
 * references a circle the user has since deleted) and re-normalize. This is what
 * makes a restored grouping resilient to stale keys — unknown keys are simply
 * ignored, and a group that shrinks below two valid keys dissolves.
 */
export function sanitizeColumnGroups(
  groups: readonly (readonly CircleKey[])[],
  validKeys: readonly CircleKey[],
): ColumnGroup[] {
  const valid = new Set(validKeys);
  return normalizeColumnGroups(groups.map((g) => g.filter((k) => valid.has(k))));
}

/**
 * Parse the raw localStorage string into a sanitized grouping. Tolerant by
 * design: a missing value, malformed JSON, a non-array payload, or non-string
 * entries all resolve to a safe result (no throw), and stale keys are pruned
 * against `validKeys`.
 */
export function parseColumnGroups(
  raw: string | null | undefined,
  validKeys: readonly CircleKey[],
): ColumnGroup[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const groups: CircleKey[][] = [];
  for (const group of parsed) {
    if (!Array.isArray(group)) continue;
    groups.push(group.filter((k): k is CircleKey => typeof k === 'string'));
  }
  return sanitizeColumnGroups(groups, validKeys);
}

/** Serialize a grouping to the compact JSON string stored in localStorage. */
export function serializeColumnGroups(
  groups: readonly (readonly CircleKey[])[],
): string {
  return JSON.stringify(groups);
}

/**
 * Group `sourceKey` into the column slot that currently holds `targetKey`. The
 * source is first pulled out of any group it was in, then appended to the
 * target's group (or a fresh `[targetKey, sourceKey]` group is started when the
 * target was standalone). Grouping a key with itself, or re-grouping two keys
 * that already share a slot, is a no-op. The result is normalized.
 */
export function groupColumns(
  groups: readonly (readonly CircleKey[])[],
  sourceKey: CircleKey,
  targetKey: CircleKey,
): ColumnGroup[] {
  if (sourceKey === targetKey) return normalizeColumnGroups(groups);
  const without = groups.map((g) => g.filter((k) => k !== sourceKey));
  const targetGroup = without.find((g) => g.includes(targetKey));
  if (targetGroup) {
    targetGroup.push(sourceKey);
  } else {
    without.push([targetKey, sourceKey]);
  }
  return normalizeColumnGroups(without);
}

/**
 * Split `key` back out of its column slot so it renders as its own column again.
 * A no-op for a key that isn't grouped. The result is normalized (so the group
 * it leaves also dissolves if only one key remains).
 */
export function splitColumn(
  groups: readonly (readonly CircleKey[])[],
  key: CircleKey,
): ColumnGroup[] {
  return normalizeColumnGroups(groups.map((g) => g.filter((k) => k !== key)));
}

/**
 * Turn the visible circle `order` plus the grouping into the ordered list of
 * column SLOTS the board renders left → right. Each slot is one or more circle
 * keys stacked in a shared column. A grouped slot takes the position of its
 * FIRST member in `order` and lists its members in `order` sequence (so the
 * stack order is stable and matches the board's closest → distant axis); every
 * other circle is its own single-key slot. Keys present in the grouping but not
 * in `order` are ignored, and a group with only one visible member degrades
 * gracefully to a plain column.
 *
 * The reserved `SELF_COLUMN_KEY` ("You") is treated like any other member EXCEPT
 * that it is always PINNED FIRST within its slot (so the "You" column renders on
 * top of whatever ring it docks into). To place the "You" column the caller
 * includes `SELF_COLUMN_KEY` in `order` at the leading position; a `[you]`-only
 * slot then simply renders as the standalone leading "You" column.
 */
export function computeColumnSlots(
  order: readonly CircleKey[],
  groups: readonly (readonly CircleKey[])[],
): ColumnGroup[] {
  const keyToGroup = new Map<CircleKey, ReadonlySet<CircleKey>>();
  for (const group of groups) {
    const set = new Set(group);
    for (const key of group) keyToGroup.set(key, set);
  }
  const slots: ColumnGroup[] = [];
  const emitted = new Set<CircleKey>();
  for (const key of order) {
    if (emitted.has(key)) continue;
    const group = keyToGroup.get(key);
    if (group && group.size >= 2) {
      const members = order.filter((k) => group.has(k));
      for (const member of members) emitted.add(member);
      slots.push(members.length >= 2 ? pinSelfFirst(members) : [key]);
      continue;
    }
    emitted.add(key);
    slots.push([key]);
  }
  return slots;
}
