import { useCallback, useMemo } from 'react';

import { setSetting } from '@/data/repository';
import { bumpVersion } from '@/data/store';
import { useSetting } from '@/hooks/use-dunbar-data';
import {
  addCustomStarter,
  CONVERSATION_STARTERS_CUSTOM_KEY,
  parseCustomStarters,
  removeCustomStarter,
  serializeCustomStarters,
  updateCustomStarter,
} from '@/lib/custom-starters';
import { writeImessageCustomStarters } from '@/lib/imessage-bridge';

/** The reactive custom-starters store plus its mutators. */
export type CustomStarters = {
  /** The user's saved custom starters (trimmed, de-duped, capped), newest last. */
  items: string[];
  /** Append a starter (blank/duplicate/over-cap adds are ignored). */
  add: (text: string) => void;
  /** Remove the starter at `index`. */
  remove: (index: number) => void;
  /** Replace the starter at `index` (editing to empty removes it). */
  update: (index: number, text: string) => void;
};

/**
 * Reactive access to the user's custom conversation starters, persisted in the
 * settings table (so they ride paired-device DB sync — no backend). Reads through
 * the setting-backed {@link useSetting} so the picker re-renders whenever the row
 * changes; every mutation persists the normalized list, bumps the store version
 * (the reactive trigger — mirrors the other setting-backed reads, and covers the
 * desktop/web sql.js host, which has no native SQLite change listener), and pushes
 * the fresh list into the iMessage extension's App Group snapshot (native-only,
 * best-effort no-op elsewhere).
 */
export function useCustomStarters(): CustomStarters {
  const raw = useSetting(CONVERSATION_STARTERS_CUSTOM_KEY);
  const items = useMemo(() => parseCustomStarters(raw), [raw]);

  const persist = useCallback((next: string[]) => {
    void (async () => {
      await setSetting(CONVERSATION_STARTERS_CUSTOM_KEY, serializeCustomStarters(next));
      bumpVersion();
      void writeImessageCustomStarters(next);
    })();
  }, []);

  const add = useCallback(
    (text: string) => persist(addCustomStarter(items, text)),
    [items, persist],
  );
  const remove = useCallback((index: number) => persist(removeCustomStarter(items, index)), [
    items,
    persist,
  ]);
  const update = useCallback(
    (index: number, text: string) => persist(updateCustomStarter(items, index, text)),
    [items, persist],
  );

  return { items, add, remove, update };
}
