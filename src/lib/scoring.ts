import { useSyncExternalStore } from 'react';

import {
  getSetting,
  hasEphemeralContactPhotos,
  hasRemoteContactPhotos,
  localizeRemoteContactPhotos,
  recomputeAllScores,
  setSetting,
} from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { getContactsAccess, importContacts } from '@/lib/contacts';
import { contactsImportOverallFraction } from '@/lib/contacts-import-progress';

/** Settings flag: set once the address book has been imported at least once. */
export const CONTACTS_IMPORTED_KEY = 'contacts_imported';

/** Settings key: epoch ms of the last background contacts auto-sync. */
export const CONTACTS_LAST_SYNC_KEY = 'contacts_last_sync';

/** Re-scan the address book at most once a day on launch/foreground. */
const AUTO_SYNC_THROTTLE_MS = 24 * 60 * 60 * 1000;

/**
 * Non-blocking contacts import + cross-source rescoring.
 *
 * Large address books (thousands of contacts) are imported and scored off the
 * press handler so the UI never freezes: work runs in the JS background with
 * progress published through this store, and `recomputeAllScores` yields
 * between chunks. Other connectors (Calendar, Spreadsheet) reuse
 * `rescoreInBackground` to fold their new signals into the unified score.
 *
 * Overall fraction bands (see `contactsImportOverallFraction`):
 *   import  0.05 → 0.55
 *   scoring 0.55 → 1.00
 */

export type ScoringStatus = 'idle' | 'running' | 'done' | 'error';

export type ContactsImportState = {
  status: ScoringStatus;
  /** 0..1 across import (0.05→0.55) then scoring (0.55→1) */
  fraction: number;
  imported: number;
  needsPermission: boolean;
  /**
   * Permission permanently denied — UI should open system Settings instead of
   * re-prompting (which would no-op with no dialog).
   */
  needsSettings: boolean;
  unavailable: boolean;
};

const INITIAL: ContactsImportState = {
  status: 'idle',
  fraction: 0,
  imported: 0,
  needsPermission: false,
  needsSettings: false,
  unavailable: false,
};

let state: ContactsImportState = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function patch(next: Partial<ContactsImportState>) {
  state = { ...state, ...next };
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot() {
  return state;
}

/** Reset the UI banner back to idle (e.g. after the user dismisses it). */
export function resetContactsImportBanner(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL });
}

/** Import the entire address book, then rescore — non-blocking, with progress. */
export function startContactsImport(): void {
  if (state.status === 'running') return;
  patch({
    ...INITIAL,
    status: 'running',
    fraction: contactsImportOverallFraction('import', 0),
  });

  void (async () => {
    try {
      const res = await importContacts(undefined, (f) =>
        patch({ fraction: contactsImportOverallFraction('import', f) }),
      );
      if (res.unavailable) {
        patch({ status: 'error', unavailable: true });
        return;
      }
      if (!res.granted) {
        patch({
          status: 'error',
          needsPermission: true,
          needsSettings: !!res.needsSettings,
        });
        return;
      }
      if (res.importFailed) {
        // Granted but import threw — generic error, not permission wording.
        patch({ status: 'error' });
        return;
      }
      patch({
        imported: res.count,
        fraction: contactsImportOverallFraction('score', 0),
      });
      // Persist that contacts have been connected so the UI shows "Connected"
      // across app restarts (the in-memory store above resets each launch).
      await setSetting(CONTACTS_IMPORTED_KEY, '1');
      await recomputeAllScores((f) =>
        patch({ fraction: contactsImportOverallFraction('score', f) }),
      );
      // First import → rank/quota sort runs once automatically (no prompt);
      // connecting Contacts later as a re-sync leaves circles untouched.
      await notifyImportComplete('contacts');
      patch({ status: 'done', fraction: 1 });
    } catch {
      patch({ status: 'error' });
    }
  })();
}

/**
 * After opening system Settings for Contacts, clear `needsSettings` so the next
 * tap retries `startContactsImport` instead of re-opening Settings.
 */
export function contactsSettingsOpened(): void {
  if (!state.needsSettings) return;
  patch({ needsSettings: false });
}

/** Fire-and-forget rescore after Calendar / Spreadsheet imports. */
export function rescoreInBackground(): void {
  void recomputeAllScores().catch(() => undefined);
}

/** Subscribe to contacts-import + scoring progress from any component. */
export function useContactsImport(): ContactsImportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// --- Background auto-sync + "new people found" notice --------------------

export type NewPeopleNotice = { count: number; at: number };

let notice: NewPeopleNotice | null = null;
const noticeListeners = new Set<() => void>();

function emitNotice() {
  for (const l of noticeListeners) l();
}

/** Raise the "we found N new people" toast (consumed by NewPeopleToast). */
export function notifyNewPeople(count: number): void {
  if (count <= 0) return;
  // Coalesce repeated finds in one session so the count keeps climbing.
  notice = { count: (notice?.count ?? 0) + count, at: Date.now() };
  emitNotice();
}

export function clearNewPeopleNotice(): void {
  notice = null;
  emitNotice();
}

export function useNewPeopleNotice(): NewPeopleNotice | null {
  return useSyncExternalStore(
    (cb) => {
      noticeListeners.add(cb);
      return () => noticeListeners.delete(cb);
    },
    () => notice,
    () => notice,
  );
}

/**
 * Silently re-scan the address book to discover newly-added people, then fold
 * them into the unified score. Runs on launch/foreground and is safe to call
 * unconditionally — it no-ops unless:
 *   • contacts were connected at least once (we never silently read contacts a
 *     user hasn't opted into), and
 *   • permission is still granted (checked without prompting), and
 *   • it hasn't already synced within the throttle window.
 * When new people are found it rescores and raises the new-people notice. New
 * rows are filed into the intake ("New") circle (matching `syncNewContacts`);
 * `importContacts` only assigns the circle on INSERT, so existing people keep
 * whatever circle they're already in.
 */
export function autoSyncContacts(): void {
  if (state.status === 'running') return;
  void (async () => {
    try {
      const everConnected = await getSetting(CONTACTS_IMPORTED_KEY);
      if (!everConnected) return;

      const access = await getContactsAccess();
      if (!access.granted) return;

      const lastStr = await getSetting(CONTACTS_LAST_SYNC_KEY);
      const last = lastStr ? Number(lastStr) : 0;
      if (Number.isFinite(last) && Date.now() - last < AUTO_SYNC_THROTTLE_MS) return;

      const res = await importContacts(undefined, undefined, INTAKE_CIRCLE_KEY);
      if (!res.granted) return;
      await setSetting(CONTACTS_LAST_SYNC_KEY, String(Date.now()));

      if (res.count > 0) {
        await recomputeAllScores();
        notifyNewPeople(res.count);
      }
    } catch {
      // Best-effort background work — never surface an error here.
    }
  })();
}

/**
 * One-shot heal for contact photos still stored as iOS cache paths. Fire-and-
 * forget on launch: if contacts were imported, permission is still granted, and
 * at least one `photo_uri` is ephemeral, re-run `importContacts` so
 * `bulkAddPeople` persists thumbnails into the document directory and bumps the
 * reactive store when rows change. Skips when the daily auto-sync is due (that
 * path already re-imports — and now bumps on photo-only updates too).
 *
 * NULL `photo_uri` rows are not ephemeral; heal those via Settings → Connections
 * → Contacts re-import (`startContactsImport`), which always calls
 * `importContacts` with `Contacts.Fields.Image`.
 */
export function backfillEphemeralContactPhotos(): void {
  if (state.status === 'running') return;
  void (async () => {
    try {
      const everConnected = await getSetting(CONTACTS_IMPORTED_KEY);
      if (!everConnected) return;

      const access = await getContactsAccess();
      if (!access.granted) return;

      if (!hasEphemeralContactPhotos()) return;

      // Only run inside the throttle window: when sync is due, `autoSyncContacts`
      // already calls `importContacts`. When sync was recent but photos are still
      // ephemeral (e.g. auto-sync found 0 new people), this path heals them.
      const lastStr = await getSetting(CONTACTS_LAST_SYNC_KEY);
      const last = lastStr ? Number(lastStr) : 0;
      if (!Number.isFinite(last) || Date.now() - last >= AUTO_SYNC_THROTTLE_MS) return;

      await importContacts();
    } catch {
      // Best-effort background work — never surface an error here.
    }
  })();
}

/**
 * One-shot heal for contact photos still stored as remote `http(s)://` URLs
 * (e.g. imported from a vCard `PHOTO:https://…`). Fire-and-forget on launch:
 * downloads each remote avatar into the document dir and rewrites the row to a
 * local `file://` uri, so the Avatar stops falling back to initials once the
 * photo is on disk. No-ops when nothing is remote; bounded concurrency and
 * graceful per-photo failure live in `localizeRemoteContactPhotos`, so a slow
 * or offline host never blocks the UI or the launch path.
 */
export function backfillRemoteContactPhotos(): void {
  if (state.status === 'running') return;
  void (async () => {
    try {
      if (!hasRemoteContactPhotos()) return;
      await localizeRemoteContactPhotos();
    } catch {
      // Best-effort background work — never surface an error here.
    }
  })();
}
