/**
 * Presentation helpers for the Settings ▸ History "recent actions" list — how one
 * reversible action (a merge, a delete, or a circle move) reads as a row, and
 * whether it can still be undone.
 *
 * Pure by design (no DB handle, no React): the durable write lives in
 * `repository.ts` (`recordUndoableAction`) and the undo dispatch in
 * `undoRecordedAction`; the row shape it stores lives in `action_events` (see
 * `data/schema.ts`). This module only turns a stored row into copy, so every rule
 * is unit-testable on its own and the Settings screen stays a thin renderer.
 */

import { formatRelative } from '@/lib/format';

/** Which reversible action a History row records — mirrors `action_events.kind`. */
export type ActionKind = 'merge' | 'delete' | 'move';

/** The subset of an `action_events` row the History UI renders. */
export type ActionHistoryEvent = {
  id: string;
  kind: string;
  createdAt: number;
  summary: string;
  undoneAt: number | null;
};

/** Short leading badge per kind. Unknown/legacy kinds fall back to a neutral word. */
const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  merge: 'Merge',
  delete: 'Removed',
  move: 'Move',
};

export function actionKindLabel(kind: string): string {
  return (ACTION_KIND_LABELS as Record<string, string>)[kind] ?? 'Action';
}

/** True while this action can still be reversed (it hasn't been undone yet). */
export function isActionUndoable(event: Pick<ActionHistoryEvent, 'undoneAt'>): boolean {
  return event.undoneAt == null;
}

/**
 * The row's sub-line: how long ago the action happened, or "Undone <when>" once
 * it has been reversed — so the log honestly records both the action and its undo
 * rather than silently dropping the entry.
 */
export function actionSubtitle(
  event: Pick<ActionHistoryEvent, 'createdAt' | 'undoneAt'>,
  now: number = Date.now(),
): string {
  if (event.undoneAt != null) return `Undone ${formatRelative(event.undoneAt, now)}`;
  return formatRelative(event.createdAt, now);
}
