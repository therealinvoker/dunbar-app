import { useEffect } from 'react';
import { Platform } from 'react-native';

import type { InfoField } from '@/data/types';
import { addInfoSuggestions, type InfoSuggestion } from '@/hooks/use-info-suggestions';

/**
 * Desktop (Electron web) TEXT-BACK REVIEW bridge — the delivery counterpart of
 * `DesktopInfoAnswerBridge`. When the desktop sweep (dunbar-desktop
 * `lib/infoReplySweep.js` + the `info-textback-sweep` handler) has an LLM extract
 * proposed field updates from a friend's freeform reply, the shell pushes those
 * proposals INTO this app view via `window.__dunbarReceiveInfoSuggestions`. We
 * DON'T apply anything here — we stash the proposals in the app-side
 * `use-info-suggestions` store, the single source of truth the review flow derives
 * from: `SuggestionToastController` raises ONE aggregated persistent bottom-right
 * toast, tapping it opens the Assistant list, and a row opens the friend's card
 * for the explicit per-field Accept/Reject through the real repository seam. Web/
 * desktop only; a no-op on native (mobile stays link-only). The transport
 * contract (`window.__dunbarReceiveInfoSuggestions`) is unchanged — only what the
 * app DOES on arrival (stash → derive) has moved.
 */

/**
 * One proposal as the desktop sweep delivers it: a person + the fields it filled. `token` is present
 * for a text-back reply (it answers a pending request) and ABSENT for an unsolicited shared contact
 * card (vCard), which the desktop matched by sender handle → personId.
 */
type IncomingSuggestion = {
  token?: string;
  personId: string;
  /** The requested fields this reply was matched against. */
  fields: InfoField[];
  /** Proposed values keyed by field; a field absent/null here has no confident guess. */
  answers: Partial<Record<InfoField, unknown>>;
  /** A short excerpt of the reply, shown on the card for context. */
  replyExcerpt?: string;
};

type ReceivePayload = { suggestions?: IncomingSuggestion[] };
type ReceiveResult = { ok: true; received: number } | { ok: false; error: string };

/** Flatten a delivered proposal into one store entry per field that has a non-null proposed value. */
function toStoreEntries(incoming: IncomingSuggestion, receivedAt: number): InfoSuggestion[] {
  if (!incoming || !incoming.personId || !Array.isArray(incoming.fields)) return [];
  const answers = incoming.answers && typeof incoming.answers === 'object' ? incoming.answers : {};
  const excerpt = typeof incoming.replyExcerpt === 'string' ? incoming.replyExcerpt : '';
  return incoming.fields
    .filter((field) => answers[field] !== undefined && answers[field] !== null)
    .map((field) => ({
      token: incoming.token,
      personId: incoming.personId,
      field,
      value: answers[field],
      replyExcerpt: excerpt,
      receivedAt,
    }));
}

export function DesktopInfoSuggestionsBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarReceiveInfoSuggestions?: (payload: ReceivePayload) => Promise<ReceiveResult>;
    };

    w.__dunbarReceiveInfoSuggestions = async (payload) => {
      try {
        const list = payload && Array.isArray(payload.suggestions) ? payload.suggestions : [];
        const receivedAt = Date.now();
        const entries = list.flatMap((s) => toStoreEntries(s, receivedAt));
        if (entries.length === 0) return { ok: true, received: 0 };

        // Stash into the single source of truth. `SuggestionToastController` reacts to the store to
        // raise/refresh the aggregated persistent toast (de-stacked across friends), resolving names
        // from the live people list — so the shell still never needs to send names.
        addInfoSuggestions(entries);

        return { ok: true, received: entries.length };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    return () => {
      delete w.__dunbarReceiveInfoSuggestions;
    };
  }, []);

  return null;
}
