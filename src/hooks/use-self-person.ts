import { useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';

const USER_SELF_PERSON_ID_KEY = 'user_self_person_id';

// Module-level store holding the id of the imported {@link Person} the user has
// designated as THEMSELVES — the single occupant of the fixed "You" column on
// the desktop-web circles board. It sits beside the display-name / linked-contact
// / user-profile stores and follows the exact same module-store pattern so every
// consumer reacts to a designate/clear immediately (via `useSelfPersonId`)
// without threading a context through the tree. Initialised synchronously from
// the database at startup via `loadSelfPersonIdSync()`.
//
// This is DISTINCT from `user_contact_id` (the OS/device contact id the user
// picks on native, which has no `Person` row) — it stores a real board `Person`
// id so the "You" card can open `/person/[id]` with the SAME navigation every
// other profile card uses. iOS/expo-contacts exposes no first-class unified-me
// card API, so the self person is DESIGNATED by the user (via the Profile
// self-link picker or the "You" column's "Set up your card" affordance) rather
// than auto-detected.
let selfPersonId = '';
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

function getSnapshot(): string {
  return selfPersonId;
}

/** Load the saved self-person id synchronously, before the first render. */
export function loadSelfPersonIdSync(): void {
  selfPersonId = getSettingSync(USER_SELF_PERSON_ID_KEY) ?? '';
}

/** The current self-person id (non-reactive), for async paths that can't use the hook. */
export function getSelfPersonId(): string {
  return selfPersonId;
}

/** Designate the person that represents the user, notify subscribers, and persist it. */
export function setSelfPersonId(id: string): void {
  const trimmed = id.trim();
  if (trimmed === selfPersonId) return;
  selfPersonId = trimmed;
  emit();
  void setSetting(USER_SELF_PERSON_ID_KEY, trimmed);
}

/** Clear the designated self person (empties the "You" column back to its setup state). */
export function clearSelfPersonId(): void {
  if (!selfPersonId) return;
  selfPersonId = '';
  emit();
  void setSetting(USER_SELF_PERSON_ID_KEY, '');
}

/**
 * Reactive id of the person the user designated as themselves. Empty string
 * means "not designated yet" — the "You" column then shows its setup state.
 */
export function useSelfPersonId(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
