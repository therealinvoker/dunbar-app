import { useSyncExternalStore } from 'react';

/**
 * A pending "would you rate Dunbar?" question.
 *
 * This exists because the review ask has to be able to come from anywhere — one of its three triggers
 * fires from the Assistant answer-poll, which is not a React component at all — while the dialog it
 * needs is a single root-mounted `<ReviewPrompt />`. Same shape as `use-resort-prompt`, with one
 * difference: the caller is awaiting an ANSWER rather than firing a callback, because in
 * `@/lib/store-review` the difference between yes and no decides both whether the App Store opens and
 * how the ask is recorded.
 *
 * `id` increases per request so re-asking re-shows the dialog.
 */
export type ReviewPrompt = {
  id: number;
  /** Settle the awaiting caller. Clears the prompt first, so the dialog closes either way. */
  resolve: (consented: boolean) => void;
};

let prompt: ReviewPrompt | null = null;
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

function getSnapshot(): ReviewPrompt | null {
  return prompt;
}

/**
 * Ask the user, in-app, whether they're willing to go to the App Store and leave a review. Resolves
 * `true` only on an explicit yes; a no, a backdrop tap and a hardware back all resolve `false`.
 *
 * Deliberately NOT a fire-and-forget: the whole point of the design is that the trip to the App Store
 * is consented rather than silent, so the caller has to be able to wait for the answer.
 *
 * If a prompt is somehow already on screen this resolves `false` rather than stacking a second dialog.
 * Unreachable in practice — `@/lib/store-review` allows one ask per session and takes that lock
 * before it gets here — but a stacked modal is a worse failure than a declined ask.
 *
 * Never resolves if no `<ReviewPrompt />` is mounted. That is a hang rather than a crash, and it is
 * confined to the fire-and-forget task that called it; the ask simply goes unrecorded and comes round
 * again next launch.
 */
export function requestReviewConsent(): Promise<boolean> {
  if (prompt) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    prompt = {
      id: nextId++,
      resolve: (consented) => {
        prompt = null;
        emit();
        resolve(consented);
      },
    };
    emit();
  });
}

/** Reactive current review prompt (or null). */
export function useReviewPrompt(): ReviewPrompt | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Drop any pending prompt without answering it. Tests only. */
export function resetReviewPromptForTests(): void {
  prompt = null;
  listeners.clear();
  nextId = 1;
}
