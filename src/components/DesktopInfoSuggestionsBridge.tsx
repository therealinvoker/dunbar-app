import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { getPerson } from '@/data/repository';
import type { InfoField } from '@/data/types';
import { addInfoSuggestions, type InfoSuggestion } from '@/hooks/use-info-suggestions';
import { showUndoToast } from '@/hooks/use-undo-toast';

/**
 * Desktop (Electron web) TEXT-BACK REVIEW bridge — the delivery counterpart of
 * `DesktopInfoAnswerBridge`. When the desktop sweep (dunbar-desktop
 * `lib/infoReplySweep.js` + the `info-textback-sweep` handler) has an LLM extract
 * proposed field updates from a friend's freeform reply, the shell pushes those
 * proposals INTO this app view via `window.__dunbarReceiveInfoSuggestions`. We
 * DON'T apply anything here — we stash the proposals in the app-side
 * `use-info-suggestions` store (so a dismissed toast never loses them) and raise a
 * dismissable "review" toast that navigates to the friend's card, where the user
 * makes the explicit per-field Accept/Reject decision through the real repository
 * seam. Web/desktop only; a no-op on native (mobile stays link-only).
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

        addInfoSuggestions(entries);

        // One review toast per affected friend, resolving the name from the local DB (the shell
        // never needs to send names). Tapping opens that friend's card; DISMISSING keeps the
        // suggestions — they stay retrievable in the card's "Suggested updates" section.
        const personIds = [...new Set(entries.map((e) => e.personId))];
        await Promise.all(
          personIds.map(async (personId) => {
            let name = 'A friend';
            try {
              const person = await getPerson(personId);
              if (person && person.name) name = person.name;
            } catch {
              // best-effort name; the toast still routes to the correct card by id
            }
            // Distinguish the two sources by the presence of a request token (no new payload field):
            // a text-back reply answers a pending request; a token-less proposal is a shared card.
            const hasToken = entries.some((e) => e.personId === personId && e.token);
            const message = hasToken
              ? `${name} texted back some updates — review`
              : `${name} shared updated contact info — review`;
            showUndoToast(message, () => router.push(`/person/${personId}`), 'Review');
          }),
        );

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
