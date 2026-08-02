import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';

import { usePeople } from '@/hooks/use-dunbar-data';
import { useAllInfoSuggestions } from '@/hooks/use-info-suggestions';
import { clearPersistentToast, showPersistentToast } from '@/hooks/use-persistent-toast';
import { suggestionToastMessage } from '@/lib/suggestion-summary';

/**
 * The single controller that keeps the PERSISTENT bottom-right toast in lockstep
 * with the FM "suggested updates" store. Root-mounted (renders nothing) so the
 * toast, the Assistant review list, and the friend-card section all derive from
 * ONE source of truth: whenever the pending set is non-empty it raises a single
 * AGGREGATED persistent toast (never N stacked ones); when the last suggestion is
 * accepted/rejected anywhere the toast clears itself.
 *
 * Tapping the toast opens the Assistant surface (`/request-info`), where the
 * review list lives. The ✕ latches a dismissal keyed on the NEWEST arrival time,
 * so the toast stays gone while the user works — until a genuinely NEW suggestion
 * arrives (a later `receivedAt`), which re-raises it.
 */
export function SuggestionToastController() {
  const suggestions = useAllInfoSuggestions();
  const people = usePeople();

  // The newest arrival time in the pending set — the "signature" a dismissal
  // latches on, so only a strictly newer suggestion re-raises a dismissed toast.
  // Because a new arrival always carries a later `receivedAt` (ms) than any set
  // dismissed before it, the latch releases itself — no reset needed when the set
  // empties (a stale dismissed signature can never match a future arrival's).
  const signature = suggestions.reduce((max, s) => Math.max(max, s.receivedAt), 0);
  const [dismissedSig, setDismissedSig] = useState<number | null>(null);

  const nameFor = useMemo(() => {
    const byId = new Map(people.map((p) => [p.id, p.name]));
    return (personId: string) => byId.get(personId);
  }, [people]);

  // The last message we pushed to the toast, so an unrelated re-render (e.g. the
  // people list refreshing) doesn't needlessly re-fire an identical toast.
  const shownRef = useRef<string | null>(null);

  useEffect(() => {
    if (suggestions.length === 0) {
      clearPersistentToast();
      shownRef.current = null;
      return;
    }
    // Respect a dismissal until a newer suggestion arrives (signature climbs).
    if (dismissedSig === signature) {
      clearPersistentToast();
      shownRef.current = null;
      return;
    }
    const message = suggestionToastMessage(suggestions, nameFor);
    if (!message || shownRef.current === message) return;
    shownRef.current = message;
    showPersistentToast(message, {
      onPress: () => router.push('/request-info'),
      onDismiss: () => setDismissedSig(signature),
    });
  }, [suggestions, signature, dismissedSig, nameFor]);

  return null;
}
