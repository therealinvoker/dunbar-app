import { useEffect } from 'react';

import { noteCaughtUpReached } from '@/lib/store-review';

/**
 * Fire the caught-up App Store review trigger when the Today deck settles on the "Great job, you're
 * up to date" card.
 *
 * Lives here, outside `today.tsx`, so the screen's involvement is a single call: the Today tab is a
 * dense, heavily perf-tuned file and the review policy has no business growing inside it. Everything
 * this hook knows is "the caught-up card is the active page"; every question about whether that
 * should become a prompt belongs to `@/lib/store-review`.
 *
 * Edge-triggered on the false→true transition, and idempotent beyond that: the caught-up card is a
 * page in a swipe deck, so the user can land on it, swipe away and land again many times in a
 * sitting. `noteCaughtUpReached` collapses those repeats to one evaluation per session, and the
 * persisted once-ever flag collapses every later session to nothing.
 *
 * @param atCaughtUpCard whether the caught-up card is the deck's ACTIVE page (not merely mounted —
 *   the deck pre-mounts several cards ahead, and a card the user hasn't reached is not a moment)
 */
export function useCaughtUpStoreReview(atCaughtUpCard: boolean): void {
  useEffect(() => {
    if (!atCaughtUpCard) return;
    noteCaughtUpReached();
  }, [atCaughtUpCard]);
}
