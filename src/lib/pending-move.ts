import type { CircleKey } from '@/constants/theme';
import { BUILTIN_CIRCLE_ORDER } from '@/lib/circles';

/**
 * A pending circle move surfaced by the bottom Undo snackbar. The DB already
 * reflects `to`; the snackbar is confirm UI only (Undo calls `setCircle` back to
 * `from`).
 */
export type PendingMove = {
  id: string;
  from: CircleKey;
  to: CircleKey;
  name: string;
  /**
   * Index in the source circle list at commit time. Retained on the swipe-move
   * API (`onMove`) for callers; the Undo affordance no longer renders in-list, so
   * it is no longer used for row placement.
   */
  fromIndex: number;
  /**
   * `Date.now()` when the swipe committed. The snackbar's auto-dismiss derives
   * its remaining hold from this so a re-render (a background sync, a board
   * re-bucket) resumes the countdown instead of resetting it.
   */
  committedAt: number;
};

/**
 * Milliseconds left before the pending move should auto-dismiss, given the hold
 * window and the time already elapsed since commit. Never negative, so an
 * already-expired move dismisses immediately. (Still shared with the pending-
 * DELETE strip, which keeps its own timestamp-anchored fade.)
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
