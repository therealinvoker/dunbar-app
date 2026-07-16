import { useCallback, useEffect, useRef, useState } from 'react';

import {
  hideContactWithUndo,
  mergePeopleWithUndo,
  undoHide,
  undoMerge,
  type HideUndo,
  type MergeUndo,
} from '@/data/repository';
import { pendingHoldRemaining } from '@/lib/pending-move';
import { addSelection, toggleSelection } from '@/lib/selection';

/**
 * How long a pending-delete confirm strip stays fully visible before it
 * dissolves and the deferred DB hide commits. Longer than a move confirm so
 * there's comfortable time to tap Undo on a destructive action. Shared by every
 * surface (Circles, Insights ▸ Drifting) so the strip fade and the deferred
 * commit stay in lock-step wherever the selection lives.
 */
export const CONTACT_DELETE_HOLD_MS = 5000;
/** Fade + height collapse duration for a pending-delete strip. */
export const CONTACT_DELETE_FADE_MS = 350;
/** Auto-dismiss for the merge Undo snackbar. */
export const CONTACT_MERGE_UNDO_MS = 4000;

/** A minimal deletable contact — only what the pending-delete strip renders. */
export type DeletableContact = { id: string; name: string };

/** A pending delete showing an inline "Deleted · Undo" strip in the row's place. */
export type PendingDelete = { id: string; name: string; committedAt: number };

/**
 * The undo snackbar payload. `merge` reverses a multi-select merge; `delete`
 * reverses a removal (kept for parity with the swipe path) — both via a
 * repository-captured snapshot.
 */
export type SelectionSnack =
  | { kind: 'merge'; undo: MergeUndo; count: number }
  | { kind: 'delete'; id: string; undo: HideUndo | null; name: string };

type Options = {
  /**
   * Keep pending-delete strips fully visible and suspend the deferred hide
   * (e.g. while a guided tour waits on an Undo). Defaults to false.
   */
  holdOpen?: boolean;
  /** Fired when a destructive delete is registered (e.g. a tour move counter). */
  onMutate?: () => void;
  /** Fired when an Undo is invoked (e.g. a tour undo counter). */
  onUndo?: () => void;
};

/**
 * Surface-agnostic contact multi-select: long-press to enter selection, tap to
 * toggle, then Merge (2+) or Delete (1+) the chosen contacts. Owns the whole
 * merge/delete + Undo lifecycle so the Circles carousel and the Insights ▸
 * Drifting list drive identical behavior from one place:
 *  - Merge collapses the selected cards optimistically (`removedIds`), merges via
 *    the repository, restores the survivor, and offers an Undo snackbar.
 *  - Delete defers the real hide: each target becomes a `pendingDelete` (an
 *    inline "Deleted · Undo" strip), and the deferred `hideContactWithUndo`
 *    commit runs on a per-id timer anchored to `committedAt`, so Undo (tapped
 *    before then) just drops the strip and the contact stays put.
 *
 * The hook is presentation-free: callers render the selection bar + strips and
 * filter their own list by `removedIds`.
 */
export function useContactSelection(options: Options = {}) {
  const { holdOpen = false, onMutate, onUndo } = options;

  // Latest callbacks read from a ref so timers/handlers don't re-bind on every
  // render just because a caller passes an inline arrow.
  const cbRef = useRef({ onMutate, onUndo });
  useEffect(() => {
    cbRef.current = { onMutate, onUndo };
  }, [onMutate, onUndo]);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  // Ids optimistically dropped from the visible list the instant a delete/merge
  // commits, so the row leaves and its siblings glide up without waiting on the
  // deferred DB hide / re-fetch. Reconciled on Undo / a no-op hide.
  const [removedIds, setRemovedIds] = useState<Set<string>>(() => new Set());

  // Pending deletes keyed by person id, each showing an inline "Deleted · Undo"
  // strip. The real DB hide is deferred until the strip dissolves.
  const [pendingDeletes, setPendingDeletes] = useState<Map<string, PendingDelete>>(
    () => new Map(),
  );
  const deleteTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // One reusable undo snackbar for merge (and, for parity, delete).
  const [snack, setSnack] = useState<SelectionSnack | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const removeId = useCallback((id: string) => {
    setRemovedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const restoreId = useCallback((id: string) => {
    setRemovedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Prune the optimistic removed-ids set to the ids still present in the caller's
  // live list. Once a deferred hide lands and the person genuinely leaves the
  // list, forget their id — the row stays gone because the source no longer
  // contains it, so there's no flicker or re-add. Ids still present are kept
  // (bridging until the hide resolves); Undo / a no-op hide clears them directly.
  // Callers drive this from an effect against their own list.
  const reconcileRemovedIds = useCallback((presentIds: ReadonlySet<string>) => {
    setRemovedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (presentIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelected(new Set());
  }, []);

  // Long-press: enter selection mode (if not already) and select the pressed id.
  const enterSelection = useCallback((id: string) => {
    setSelectionMode(true);
    setSelected((prev) => addSelection(prev, id));
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => toggleSelection(prev, id));
  }, []);

  // Finish a pending delete: drop the confirm strip and run the deferred DB
  // hide, reverting the optimistic removal if nothing was hidden.
  const commitPendingDelete = useCallback(
    (id: string) => {
      setPendingDeletes((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      removeId(id);
      void hideContactWithUndo(id).then((undo) => {
        if (!undo) restoreId(id);
      });
    },
    [removeId, restoreId],
  );

  // Authoritative dissolve+commit timers, keyed by id and held in a ref so they
  // survive re-renders / row remounts. Reconciled on every change: schedule a
  // hide for each newly-pending id (anchored to its `committedAt`, so a burst of
  // deletes each commits independently on its own schedule), and cancel timers
  // for ids that were undone / already committed. Suspended while `holdOpen`.
  useEffect(() => {
    const timers = deleteTimersRef.current;
    if (!holdOpen) {
      for (const [id, del] of pendingDeletes) {
        if (timers.has(id)) continue;
        const delay =
          pendingHoldRemaining(del.committedAt, CONTACT_DELETE_HOLD_MS) + CONTACT_DELETE_FADE_MS;
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id);
            commitPendingDelete(id);
          }, delay),
        );
      }
    }
    for (const id of [...timers.keys()]) {
      if (!pendingDeletes.has(id)) {
        clearTimeout(timers.get(id));
        timers.delete(id);
      }
    }
  }, [pendingDeletes, commitPendingDelete, holdOpen]);

  useEffect(() => {
    const timers = deleteTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      if (undoTimer.current) clearTimeout(undoTimer.current);
    };
  }, []);

  // Register a pending delete for one contact (also the swipe-to-delete entry
  // point on Circles). The reconciling timer above owns the dissolve + commit.
  const onDelete = useCallback((p: DeletableContact) => {
    cbRef.current.onMutate?.();
    const committedAt = Date.now();
    setPendingDeletes((prev) => {
      const next = new Map(prev);
      next.set(p.id, { id: p.id, name: p.name, committedAt });
      return next;
    });
  }, []);

  // Undo a pending delete before it dissolves: cancel the hide timer and drop
  // the strip. The contact was never removed, so it just reappears.
  const cancelDelete = useCallback((id: string) => {
    cbRef.current.onUndo?.();
    const timers = deleteTimersRef.current;
    const t = timers.get(id);
    if (t) clearTimeout(t);
    timers.delete(id);
    setPendingDeletes((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Merge the selected contacts immediately (no confirm) and offer Undo. The
  // survivor is chosen by the repository's most-complete-record precedence.
  // Optimistically drop every selected card the instant Merge is tapped so they
  // collapse away without waiting on the DB; the survivor is un-removed once the
  // merge resolves. Reverts the optimistic removal if nothing merged.
  const mergeSelected = useCallback(async () => {
    if (selected.size < 2) return;
    const ids = [...selected];
    setSelectionMode(false);
    setSelected(new Set());
    ids.forEach(removeId);
    const result = await mergePeopleWithUndo(ids);
    if (!result) {
      ids.forEach(restoreId);
      return;
    }
    restoreId(result.survivorId);
    setSnack({ kind: 'merge', undo: result.undo, count: ids.length });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setSnack(null), CONTACT_MERGE_UNDO_MS);
  }, [selected, removeId, restoreId]);

  // Delete the selected contact(s). Reuses the exact per-row pending-delete +
  // Undo strip flow as swipe-to-delete (`onDelete` → strip → deferred
  // `hideContactWithUndo`). Works for any 1+ selection. `candidates` is the
  // caller's current list; only selected members are removed.
  const deleteSelected = useCallback(
    (candidates: readonly DeletableContact[]) => {
      if (selected.size === 0) return;
      const targets = candidates.filter((p) => selected.has(p.id));
      setSelectionMode(false);
      setSelected(new Set());
      targets.forEach((p) => onDelete(p));
    },
    [selected, onDelete],
  );

  const handleUndo = useCallback(() => {
    if (snack?.kind === 'merge') void undoMerge(snack.undo);
    else if (snack?.kind === 'delete') {
      restoreId(snack.id);
      if (snack.undo) void undoHide(snack.undo);
    }
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setSnack(null);
  }, [snack, restoreId]);

  return {
    selectionMode,
    selected,
    removedIds,
    pendingDeletes,
    snack,
    enterSelection,
    toggleSelect,
    exitSelection,
    onDelete,
    cancelDelete,
    deleteSelected,
    mergeSelected,
    handleUndo,
    removeId,
    restoreId,
    reconcileRemovedIds,
  };
}
