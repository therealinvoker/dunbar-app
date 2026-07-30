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

/** An ordered set of circle keys that share one visual column slot (2+ keys). */
export type ColumnGroup = CircleKey[];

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
      slots.push(members.length >= 2 ? members : [key]);
      continue;
    }
    emitted.add(key);
    slots.push([key]);
  }
  return slots;
}
