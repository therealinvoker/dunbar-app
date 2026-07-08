import { useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';

/** Settings key: set once the Circles-tab carousel swipe hint has played. */
const CIRCLES_SWIPE_HINT_KEY = 'circles_swipe_hint_seen';
/** Settings key: set once the Circles-tab friend-card swipe hint has played. */
const FRIEND_CARD_SWIPE_HINT_KEY = 'friend_card_swipe_hint_seen';

/** Persisted flag value written once a one-time hint has been shown. */
const SEEN = '1';

/** The two persisted first-run visual-cue flags. Both default to not-seen. */
export type OnboardingHints = {
  /** The horizontal carousel-swipe cue (swipe to change circles) has played. */
  circlesSwipeHintSeen: boolean;
  /** The friend-card swipe cue (swipe a contact card) has played. */
  friendCardSwipeHintSeen: boolean;
};

// Module-level store so the Circles screen reacts to a flag flip without a
// context, and so the "seen" state is shared app-wide. Initialized synchronously
// from the SQLite settings table at startup via `loadOnboardingHintsSync()`.
// Mirrors the theme / name-order preference stores in `use-theme.ts` /
// `use-name-order.ts`.
let hints: OnboardingHints = {
  circlesSwipeHintSeen: false,
  friendCardSwipeHintSeen: false,
};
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

function getSnapshot(): OnboardingHints {
  return hints;
}

/** Load the saved flags synchronously, before the first render. */
export function loadOnboardingHintsSync(): void {
  hints = {
    circlesSwipeHintSeen: getSettingSync(CIRCLES_SWIPE_HINT_KEY) === SEEN,
    friendCardSwipeHintSeen: getSettingSync(FRIEND_CARD_SWIPE_HINT_KEY) === SEEN,
  };
}

/** Mark the carousel-swipe cue as seen, notify subscribers, and persist it. */
export function markCirclesSwipeHintSeen(): void {
  if (hints.circlesSwipeHintSeen) return;
  hints = { ...hints, circlesSwipeHintSeen: true };
  emit();
  void setSetting(CIRCLES_SWIPE_HINT_KEY, SEEN);
}

/** Mark the friend-card swipe cue as seen, notify subscribers, and persist it. */
export function markFriendCardSwipeHintSeen(): void {
  if (hints.friendCardSwipeHintSeen) return;
  hints = { ...hints, friendCardSwipeHintSeen: true };
  emit();
  void setSetting(FRIEND_CARD_SWIPE_HINT_KEY, SEEN);
}

/** Reactive first-run onboarding-hint flags (both default to not-seen). */
export function useOnboardingHints(): OnboardingHints {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
