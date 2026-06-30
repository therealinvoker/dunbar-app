import { useSyncExternalStore } from 'react';

import { recomputeAllScores } from '@/data/repository';
import { importContacts } from '@/lib/contacts';

/**
 * Non-blocking contacts import + cross-source rescoring.
 *
 * Large address books (thousands of contacts) are imported and scored off the
 * press handler so the UI never freezes: work runs in the JS background with
 * progress published through this store, and `recomputeAllScores` yields
 * between chunks. Other connectors (Gmail, Calendar, Spreadsheet) reuse
 * `rescoreInBackground` to fold their new signals into the unified score.
 */

export type ScoringStatus = 'idle' | 'running' | 'done' | 'error';

export type ContactsImportState = {
  status: ScoringStatus;
  /** 0..1 across import (0→0.6) then scoring (0.6→1) */
  fraction: number;
  imported: number;
  needsPermission: boolean;
  unavailable: boolean;
};

const INITIAL: ContactsImportState = {
  status: 'idle',
  fraction: 0,
  imported: 0,
  needsPermission: false,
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

/** Import the entire address book, then rescore — non-blocking, with progress. */
export function startContactsImport(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL, status: 'running', fraction: 0.08 });

  void (async () => {
    try {
      const res = await importContacts();
      if (res.unavailable) {
        patch({ status: 'error', unavailable: true });
        return;
      }
      if (!res.granted) {
        patch({ status: 'error', needsPermission: true });
        return;
      }
      patch({ imported: res.count, fraction: 0.6 });
      await recomputeAllScores((f) => patch({ fraction: 0.6 + f * 0.4 }));
      patch({ status: 'done', fraction: 1 });
    } catch {
      patch({ status: 'error' });
    }
  })();
}

/** Fire-and-forget rescore after Gmail / Calendar / Spreadsheet imports. */
export function rescoreInBackground(): void {
  void recomputeAllScores().catch(() => undefined);
}

/** Subscribe to contacts-import + scoring progress from any component. */
export function useContactsImport(): ContactsImportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
