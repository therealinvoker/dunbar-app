import { CIRCLE_KEYS, CircleColors, type CircleKey } from '@/constants/theme';

/**
 * A circle move with an inline Undo strip. The DB already reflects `to`;
 * the strip is confirm UI only (Undo calls `setCircle` back to `from`).
 */
export type PendingMove = {
  id: string;
  from: CircleKey;
  to: CircleKey;
  name: string;
};

/** True when `to` is farther out than `from` on the closest→distant axis. */
export function isMovingFarther(
  from: CircleKey,
  to: CircleKey,
  order: readonly CircleKey[] = CIRCLE_KEYS,
): boolean {
  return order.indexOf(to) > order.indexOf(from);
}

/**
 * Destination label for the confirm strip: `→ Label` when moving outward,
 * `Label ←` when moving closer. Always names the destination circle.
 */
export function pendingMoveLabel(
  from: CircleKey,
  to: CircleKey,
  order: readonly CircleKey[] = CIRCLE_KEYS,
): string {
  const label = CircleColors[to].label;
  return isMovingFarther(from, to, order) ? `→  ${label}` : `${label}  ←`;
}

/** Insert or replace a pending move keyed by person id (supports multiple). */
export function upsertPendingMove(
  prev: ReadonlyMap<string, PendingMove>,
  move: PendingMove,
): Map<string, PendingMove> {
  const next = new Map(prev);
  next.set(move.id, move);
  return next;
}

/** Remove a pending move by id. Returns the same map reference if absent. */
export function removePendingMove(
  prev: ReadonlyMap<string, PendingMove>,
  id: string,
): Map<string, PendingMove> {
  if (!prev.has(id)) return prev as Map<string, PendingMove>;
  const next = new Map(prev);
  next.delete(id);
  return next;
}
