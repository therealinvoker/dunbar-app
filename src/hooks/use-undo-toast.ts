import { useSyncExternalStore } from 'react';

import { clearSuccessToast } from '@/hooks/use-success-toast';

/**
 * A transient, app-wide "we did the thing · Undo" offer. `id` increases on every
 * trigger so re-firing the same message re-shows the toast (and restarts its
 * clock); `message` is the confirmation text and `undo` reverses the action.
 * `actionLabel` names the action button (defaults to "Undo"); a caller that
 * wants a NON-reversal tap — e.g. "review" navigating to a screen — passes its
 * own label so we reuse the ONE interactive toast rather than building a bespoke
 * snackbar. Null when nothing is showing.
 */
export type UndoToast = { id: number; message: string; undo: () => void; actionLabel: string };

// Module-level store, mirroring `use-success-toast`. A root-mounted
// `<UndoToast />` subscribes once, so an Undo offered by a screen that
// immediately navigates away (the person detail delete pops back to the list)
// still lands — and stays tappable — on whatever screen the user ends up on.
let toast: UndoToast | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): UndoToast | null {
  return toast;
}

/**
 * Raise the app-wide Undo toast. Safe to call from anywhere, including right
 * before a navigation. Clears any live success toast first, since both render at
 * the same anchor and only one confirmation should be on screen. A blank message
 * is ignored.
 *
 * `actionLabel` overrides the button text (default "Undo") so the same toast can
 * offer a non-reversal action (e.g. "Review" that navigates to a friend card);
 * the `undo` callback is simply the action to run when the button is tapped.
 */
export function showUndoToast(message: string, undo: () => void, actionLabel = 'Undo'): void {
  const text = message.trim();
  if (!text) return;
  clearSuccessToast();
  toast = { id: nextId++, message: text, undo, actionLabel: actionLabel.trim() || 'Undo' };
  emit();
}

/** Clear the live Undo toast (its window elapsed, or Undo was tapped). */
export function clearUndoToast(): void {
  if (!toast) return;
  toast = null;
  emit();
}

/** Reactive current Undo toast (or null). */
export function useUndoToast(): UndoToast | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
