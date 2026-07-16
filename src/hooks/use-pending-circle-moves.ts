import { useCallback, useEffect, useRef, useState } from 'react';

import type { CircleKey } from '@/constants/theme';
import { setCircleQuiet } from '@/data/repository';
import { bumpVersionSoon } from '@/data/store';
import {
  type PendingMove,
  removePendingMove,
  upsertPendingMove,
} from '@/lib/pending-move';

/** How long the confirm strip stays fully visible before it dissolves. */
export const PENDING_MOVE_HOLD_MS = 1400;
/** Fade + height collapse duration for the confirm strip. */
export const PENDING_MOVE_FADE_MS = 350;
/**
 * How long the strip shows an "Undoing…" loader after Undo is tapped — covers
 * the reverted circle write + the coalesced list reload, so the strip only
 * disappears once the person is actually back in their original circle.
 */
export const UNDO_SPINNER_MS = 450;

/** A move to commit — everything the confirm strip and the DB write both need. */
export type CommitMoveArgs = {
  id: string;
  from: CircleKey;
  to: CircleKey;
  name: string;
  /** Optional source-list slot (unused by flat surfaces like the birthdays list). */
  fromIndex?: number;
};

/**
 * The surface-agnostic "move a contact between circles, with an inline Undo"
 * state machine, mirroring the Circles tab's move + Undo lifecycle so any list
 * (e.g. the Insights ▸ birthdays rows) gets the exact same behavior: an
 * optimistic confirm strip that self-dissolves after a short hold, backed by a
 * quiet DB write (`setCircleQuiet`) + a coalesced reactive reload
 * (`bumpVersionSoon`). Undo reverses the already-committed move the same way
 * (quiet write back to `from`), showing a brief loader until the person returns.
 *
 * Both the commit and Undo go through the shared `@/lib/pending-move` map
 * helpers and the shared repository writer, so this is glue — not a second copy
 * of the move machinery.
 */
export function usePendingCircleMoves() {
  // Swiped moves whose Undo strip is still showing, keyed by person id so several
  // can be pending at once. `setCircleQuiet` already ran at commit time.
  const [pendingMoves, setPendingMoves] = useState<Map<string, PendingMove>>(() => new Map());
  // Ids whose Undo is in flight — the strip shows an "Undoing…" loader until the
  // reverted reload lands and it swaps back to the real row.
  const [undoingIds, setUndoingIds] = useState<Set<string>>(() => new Set());

  const pendingRef = useRef(pendingMoves);
  useEffect(() => {
    pendingRef.current = pendingMoves;
  }, [pendingMoves]);

  // Authoritative dissolve timers, keyed by id and held in a ref so they survive
  // re-renders / row remounts. Removal is owned here (not the strip) so a strip
  // can never get stuck open just because its row unmounted mid-fade.
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const clearMove = useCallback((id: string) => {
    setPendingMoves((prev) => removePendingMove(prev, id));
  }, []);

  const commitMove = useCallback(
    ({ id, from, to, name, fromIndex = 0 }: CommitMoveArgs) => {
      setPendingMoves((prev) =>
        upsertPendingMove(prev, { id, from, to, name, fromIndex, committedAt: Date.now() }),
      );
      // Quiet write + coalesced reload: a rapid burst of moves triggers ONE
      // full-list reload instead of one per swipe.
      void setCircleQuiet(id, to);
      bumpVersionSoon();

      const timers = timersRef.current;
      const existing = timers.get(id);
      if (existing) clearTimeout(existing);
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          clearMove(id);
        }, PENDING_MOVE_HOLD_MS + PENDING_MOVE_FADE_MS),
      );
    },
    [clearMove],
  );

  const undoMove = useCallback((id: string) => {
    const move = pendingRef.current.get(id);
    if (!move) return;
    const timers = timersRef.current;
    const existing = timers.get(id);
    if (existing) clearTimeout(existing);

    setUndoingIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    void setCircleQuiet(move.id, move.from);
    bumpVersionSoon();

    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        setUndoingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setPendingMoves((prev) => removePendingMove(prev, id));
      }, UNDO_SPINNER_MS),
    );
  }, []);

  return { pendingMoves, undoingIds, commitMove, undoMove };
}
