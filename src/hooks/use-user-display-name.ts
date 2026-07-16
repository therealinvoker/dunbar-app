import { useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';

const USER_DISPLAY_NAME_KEY = 'user_display_name';

// Module-level store so every consumer (Settings editor, the request-info
// outreach templates) reacts to a change without threading a context through
// the tree. Initialised synchronously from the database at startup via
// `loadUserDisplayNameSync()`. Mirrors the name-order preference store.
let userDisplayName = '';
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
  return userDisplayName;
}

/** Load the saved display name synchronously, before the first render. */
export function loadUserDisplayNameSync(): void {
  userDisplayName = getSettingSync(USER_DISPLAY_NAME_KEY) ?? '';
}

/** The current display name (non-reactive), for async paths that can't use the hook. */
export function getUserDisplayName(): string {
  return userDisplayName;
}

/** Update the display name, notify subscribers immediately, and persist it. */
export function setUserDisplayName(name: string): void {
  const trimmed = name.trim();
  if (trimmed === userDisplayName) return;
  userDisplayName = trimmed;
  emit();
  void setSetting(USER_DISPLAY_NAME_KEY, trimmed);
}

/**
 * Reactive user display name plus its setter. Empty string means "not set yet".
 * Used in outreach templates and the Settings ▸ Profile editor.
 */
export function useUserDisplayName(): { name: string; setName: (name: string) => void } {
  const name = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { name, setName: setUserDisplayName };
}
