import { useSyncExternalStore } from 'react';

/**
 * What a toast is reporting.
 *   - `error` exists so a background write that FAILED can be surfaced through the
 *     same root-mounted channel without dressing it up as a success — a green tick
 *     next to "Couldn't move Paul to Inner" would be its own small lie.
 *   - `info` (the "Info pill") is for NEUTRAL, non-actionable guidance — e.g. "Pan
 *     or zoom to a city…" — that is neither a success nor a failure. It reads as a
 *     polite status (neutral dot, `role="status"`), so a plain instruction is
 *     never mislabeled as an error (accent dot + `role="alert"`).
 */
export type ToastTone = 'success' | 'error' | 'info';

/**
 * A transient, app-wide confirmation. `id` increases on every trigger so
 * re-firing the SAME message still re-shows the toast (and restarts its
 * auto-dismiss clock); `message` is the accessible text to display. Null when
 * nothing is showing.
 */
export type SuccessToast = { id: number; message: string; tone: ToastTone };

// Module-level store, mirroring the theme / name-order preference stores and the
// new-people notice in `scoring.ts`. A root-mounted `<SuccessToast />` subscribes
// once, so a confirmation raised the instant a screen navigates away still lands
// on whatever screen the user ends up on.
let toast: SuccessToast | null = null;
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

function getSnapshot(): SuccessToast | null {
  return toast;
}

/**
 * Raise the app-wide, self-dismissing toast. Safe to call from anywhere,
 * including right before a navigation — the root-mounted toast survives the
 * transition. A blank / whitespace-only message is ignored.
 */
export function showSuccessToast(message: string, tone: ToastTone = 'success'): void {
  const text = message.trim();
  if (!text) return;
  toast = { id: nextId++, message: text, tone };
  emit();
}

/**
 * Report a background failure the user would otherwise never learn about. Same
 * transient channel as a confirmation, marked so it doesn't read as one.
 */
export function showErrorToast(message: string): void {
  showSuccessToast(message, 'error');
}

/**
 * Raise an "Info pill": a NEUTRAL, non-actionable informational message / gentle
 * guidance (e.g. "Pan or zoom to a city to find friends on LinkedIn."). Same
 * transient channel and pill as a confirmation, but toned so it reads as a polite
 * status rather than a success or an error. Prefer this over `showErrorToast` for
 * anything that isn't an actual failure.
 */
export function showInfoPill(message: string): void {
  showSuccessToast(message, 'info');
}

/** Clear the live success toast (e.g. once its auto-dismiss timer fires). */
export function clearSuccessToast(): void {
  if (!toast) return;
  toast = null;
  emit();
}

/** Reactive current success toast (or null). */
export function useSuccessToast(): SuccessToast | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
