import { useSyncExternalStore } from 'react';

/**
 * A PERSISTENT, clickable toast — the third member of the app's toast family
 * (`use-success-toast`, `use-undo-toast`). Unlike those it has NO auto-dismiss
 * clock: it stays until the user acts (taps it) or dismisses it (the ✕), so it's
 * the right channel for a standing "you have things to review" prompt rather than
 * a transient confirmation.
 *
 * `id` increases on every trigger so re-firing re-shows it; `message` is the
 * accessible text; `onPress` runs when the body is tapped; `onDismiss` (optional)
 * runs when the ✕ is tapped, BEFORE the toast clears — a caller that must remember
 * "the user dismissed this exact set" latches on it. Null when nothing is showing.
 */
export type PersistentToast = {
  id: number;
  message: string;
  onPress: () => void;
  onDismiss?: () => void;
};

// Module-level store, mirroring `use-success-toast` / `use-undo-toast`. A single root-mounted
// `<PersistentToast />` subscribes once, so a prompt raised on any screen survives navigation.
let toast: PersistentToast | null = null;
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

function getSnapshot(): PersistentToast | null {
  return toast;
}

/**
 * Raise (or replace) the app-wide persistent toast. It does NOT self-dismiss —
 * only a tap (`onPress`), a ✕ (`onDismiss` + clear), or a `clearPersistentToast`
 * call removes it. A blank / whitespace-only message is ignored.
 */
export function showPersistentToast(
  message: string,
  options: { onPress: () => void; onDismiss?: () => void },
): void {
  const text = message.trim();
  if (!text) return;
  toast = { id: nextId++, message: text, onPress: options.onPress, onDismiss: options.onDismiss };
  emit();
}

/** Clear the live persistent toast (its underlying reason resolved, or ✕ was tapped). */
export function clearPersistentToast(): void {
  if (!toast) return;
  toast = null;
  emit();
}

/** Reactive current persistent toast (or null). */
export function usePersistentToast(): PersistentToast | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
