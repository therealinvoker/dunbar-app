import { useSyncExternalStore } from 'react';

/**
 * A pending "Re-sort your circles?" request, surfaced through the app's own
 * {@link ConfirmDialog} (Yes/No) instead of the browser's un-relabelable
 * `window.confirm` (Cancel/OK). `id` increases per request so re-firing re-shows
 * the dialog; `onConfirm` runs the quota sort when the user taps Yes. Null when
 * nothing is pending.
 */
export type ResortPrompt = {
  id: number;
  title: string;
  message: string;
  onConfirm: () => void;
};

// Module-level store, mirroring `use-success-toast`: a single root-mounted
// `<ResortPrompt />` subscribes once, so a prompt raised from an imperative import
// path (not a React component) still renders wherever the user currently is.
let prompt: ResortPrompt | null = null;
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

function getSnapshot(): ResortPrompt | null {
  return prompt;
}

/**
 * Raise the app-wide re-sort confirmation. Safe to call from anywhere (including
 * a non-React import path). The root-mounted `<ResortPrompt />` renders the
 * dialog; tapping Yes invokes `onConfirm`.
 */
export function requestResortPrompt(input: {
  title: string;
  message: string;
  onConfirm: () => void;
}): void {
  prompt = { id: nextId++, title: input.title, message: input.message, onConfirm: input.onConfirm };
  emit();
}

/** Dismiss the live re-sort prompt (Yes after running, or No). */
export function clearResortPrompt(): void {
  if (!prompt) return;
  prompt = null;
  emit();
}

/** Reactive current re-sort prompt (or null). */
export function useResortPrompt(): ResortPrompt | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
