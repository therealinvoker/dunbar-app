import type { CircleKey } from '@/constants/theme';
import { BUILTIN_CIRCLE_ORDER } from '@/lib/circles';

/**
 * A circle move with an inline Undo strip. The DB already reflects `to`;
 * the strip is confirm UI only (Undo calls `setCircle` back to `from`).
 *
 * `fromIndex` keeps the ghost strip in the source list’s original slot so the
 * row does not jump to the top (which remounts FlatList cells mid-swipe).
 */
export type PendingMove = {
  id: string;
  from: CircleKey;
  to: CircleKey;
  name: string;
  /** Index in the source circle list at commit time. */
  fromIndex: number;
  /**
   * `Date.now()` when the swipe committed. The confirm strip derives its
   * remaining hold from this so a remount (FlatList recycling, a background
   * sync re-render) resumes the countdown instead of resetting it — otherwise
   * a strip can get stuck open indefinitely.
   */
  committedAt: number;
};

/**
 * Milliseconds left before the confirm strip should dissolve, given the hold
 * window and the time already elapsed since commit. Never negative, so an
 * already-expired strip dissolves immediately on (re)mount.
 */
export function pendingHoldRemaining(
  committedAt: number,
  holdMs: number,
  now: number = Date.now(),
): number {
  return Math.max(0, committedAt + holdMs - now);
}

/** True when `to` is farther out than `from` on the closest→distant axis. */
export function isMovingFarther(
  from: CircleKey,
  to: CircleKey,
  order: readonly CircleKey[] = BUILTIN_CIRCLE_ORDER,
): boolean {
  return order.indexOf(to) > order.indexOf(from);
}

/**
 * Destination label for the confirm strip: `→ Label` when moving outward,
 * `Label ←` when moving closer. The destination's display `label` is supplied
 * by the caller (resolved from the dynamic registry) so this stays pure.
 */
export function pendingMoveLabel(
  from: CircleKey,
  to: CircleKey,
  label: string,
  order: readonly CircleKey[] = BUILTIN_CIRCLE_ORDER,
): string {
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

/**
 * FlatList key for a circle row. Pending confirm strips use a distinct key so
 * React Native does not recycle the mid-swipe contact-card native view (and its
 * stuck `translateX`) into the Undo strip.
 */
export function circleListKey(
  id: string,
  circleKey: CircleKey,
  pendingMoves: ReadonlyMap<string, PendingMove>,
): string {
  const pending = pendingMoves.get(id);
  if (pending && pending.from === circleKey) return `pending:${id}`;
  return id;
}

/**
 * Insert a source-circle ghost row at the index captured when the swipe
 * committed, clamped into the current list length.
 */
export function insertPendingGhost<T>(
  list: T[],
  ghost: T,
  fromIndex: number,
): T[] {
  const idx = Math.max(0, Math.min(Math.floor(fromIndex), list.length));
  const next = list.slice();
  next.splice(idx, 0, ghost);
  return next;
}
