import { useRouter } from 'expo-router';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  type ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  mergeAllDuplicateCandidates,
  mergeAllSuggestedCandidates,
  mergePeopleBatch,
  mergePeopleWithUndo,
  normalizeAllPhones,
  undoMerge,
  type DuplicateCandidate,
  type DuplicateCluster,
  type MergeUndo,
} from '@/data/repository';
import { useDuplicateCandidates } from '@/hooks/use-dunbar-data';
import { useDisplayName, useNameOrder } from '@/hooks/use-name-order';
import { useCircleMap, useColors, useThemedStyles } from '@/hooks/use-theme';
import { formatPhonePretty, type NameOrder } from '@/lib/format';

const SNACKBAR_MS = 2500;
/** A merge toast stays up a touch longer so there's a real window to tap Undo. */
const UNDO_SNACKBAR_MS = 4000;

/**
 * The single confirmation the screen can show at any moment. Modelled as one
 * discriminated union (rather than two independent booleans) so exactly ONE
 * `ConfirmDialog` — i.e. one native `<Modal>` — is ever mounted. Only the two
 * BULK actions still confirm; per-cluster merges now run immediately and offer
 * an Undo toast instead.
 *  - `all`       — bulk-merge every confident cluster.
 *  - `suggested` — bulk-merge every suggested cluster (the guarded action).
 *  - `batch`     — merge the clusters the user checkbox-selected across the list.
 */
type Dialog = { kind: 'all' } | { kind: 'suggested' } | { kind: 'batch' };

/**
 * Selecting this many (or more) clusters for a batch merge asks for a confirm
 * first — the batch has no per-item Undo, so a big irreversible merge is guarded
 * the way the "Merge all" bulk actions are, while a small selection merges
 * immediately.
 */
const BATCH_CONFIRM_THRESHOLD = 5;

/**
 * The snackbar's content: a message plus, for reversible per-cluster merges, an
 * `undo` payload that fully reverses the merge when the user taps Undo, and the
 * `clusterKey` we optimistically hid — so tapping Undo can un-hide that card.
 */
type Toast = { message: string; undo?: MergeUndo; clusterKey?: string };

/**
 * Which record survives a merge of `people`, mirroring `mergePeopleTx`'s
 * choice exactly: highest `rank` wins, ties broken by the smallest id. Used to
 * show the live "Kept" record as the user toggles a suggested cluster's subset.
 */
function pickSurvivorId(people: DuplicateCandidate[]): string | undefined {
  let best: DuplicateCandidate | undefined;
  for (const p of people) {
    if (!best) {
      best = p;
      continue;
    }
    const cmp = p.rank - best.rank;
    if (cmp > 0 || (cmp === 0 && p.id < best.id)) best = p;
  }
  return best?.id;
}

/** The name of the record that will survive a confident cluster's merge. */
function survivorName(cluster: DuplicateCluster): string {
  return cluster.people.find((p) => p.survivor)?.name ?? cluster.name;
}

export default function Duplicates() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const { clusters, loading } = useDuplicateCandidates();

  // Clusters we've optimistically hidden the instant the user tapped Merge, so
  // the card disappears immediately instead of waiting for the deferred
  // `findDuplicateCandidates` recompute. Keyed by `cluster.key`. Reconciled
  // below once the recompute lands, and cleared on Undo / a no-op merge.
  const [removedKeys, setRemovedKeys] = useState<Set<string>>(() => new Set());

  const removeClusterKey = useCallback((key: string) => {
    setRemovedKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const restoreClusterKey = useCallback((key: string) => {
    setRemovedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  // Cluster keys the user has checkbox-selected for a batch merge. Cluster-level
  // (not per-record): a checked cluster merges its whole set of records into one
  // survivor when "Merge selected" runs. Nothing is selected initially.
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  // True while a batch merge's writes are in flight, so the toolbar disables and
  // shows progress instead of firing a second overlapping batch.
  const [batchRunning, setBatchRunning] = useState(false);

  const toggleSelect = useCallback((key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedKeys(new Set()), []);

  // Free-text filter over the surfaced clusters. Trimmed + lower-cased once so
  // the memoized filter compares consistently and an all-whitespace query reads
  // as "no filter" (the original, show-everything behavior).
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const searchInputRef = useRef<TextInput>(null);

  // Defer the (potentially large) cluster list used for rendering so typing in
  // the search field and the optimistic hide stay responsive while a recompute
  // is in flight. `removedKeys` is NOT deferred, so an optimistic hide applies
  // instantly even though the deferred list lags a frame behind.
  const deferredClusters = useDeferredValue(clusters);

  // Reconcile the optimistic set with the list actually being rendered: once a
  // hidden cluster is genuinely gone from `deferredClusters` (the merge landed
  // and the recompute dropped it), forget its key — the cluster stays gone
  // because the list no longer contains it, so there's no flicker or re-add.
  // Keying off the DEFERRED list (not the raw one) keeps pruning in lockstep with
  // what's on screen, so a key is never dropped while the rendered list still
  // shows its card. Keys still present are kept hidden (bridging until the
  // recompute lands); an Undo or a no-op merge explicitly clears its key so the
  // card can reappear.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prune the optimistic removed-keys set to stay in lockstep with the rendered deferred list
    setRemovedKeys((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(deferredClusters.map((cl) => cl.key));
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (present.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [deferredClusters]);

  // Split into the two tiers, dropping optimistically-removed clusters, and when
  // a query is active keep only clusters with at least one person matching the
  // query on their display name (honoring the name-order preference) or a visible
  // detail field (email / phone) — the same fields `CandidateRow` renders.
  // Memoized so a keystroke, not every parent render, drives the recompute.
  const { visibleHigh, visibleLow } = useMemo(() => {
    const active = removedKeys.size
      ? deferredClusters.filter((cl) => !removedKeys.has(cl.key))
      : deferredClusters;
    const high = active.filter((cl) => cl.confidence === 'high');
    const low = active.filter((cl) => cl.confidence === 'low');
    if (!q) return { visibleHigh: high, visibleLow: low };
    const clusterMatches = (cl: DuplicateCluster) =>
      cl.people.some(
        (p) =>
          displayName(p.name).toLowerCase().includes(q) ||
          (p.email ? p.email.toLowerCase().includes(q) : false) ||
          (p.phone ? p.phone.toLowerCase().includes(q) : false),
      );
    return { visibleHigh: high.filter(clusterMatches), visibleLow: low.filter(clusterMatches) };
  }, [deferredClusters, removedKeys, q, displayName]);

  // The clusters a batch action can act on right now (both tiers, honoring the
  // search filter). Their keys drive "Select all"; a lookup by key resolves each
  // selection to its people ids when the merge runs.
  const selectableClusters = useMemo(
    () => [...visibleHigh, ...visibleLow],
    [visibleHigh, visibleLow],
  );
  const clusterByKey = useMemo(
    () => new Map(selectableClusters.map((cl) => [cl.key, cl])),
    [selectableClusters],
  );

  // Drop any selected key whose cluster has genuinely left the list (merged away
  // or optimistically hidden), so the count and "Merge selected" never reference
  // a cluster that's no longer on screen. Pruned against the rendered set, not
  // the raw one, to stay in lockstep with what the user sees.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep the selection in lockstep with the rendered clusters
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(selectableClusters.map((cl) => cl.key));
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (present.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectableClusters]);

  const selectedCount = selectedKeys.size;
  const allSelected = selectableClusters.length > 0 && selectedCount === selectableClusters.length;

  const selectAll = useCallback(() => {
    setSelectedKeys(new Set(selectableClusters.map((cl) => cl.key)));
  }, [selectableClusters]);

  // Only surface the friendly empty state once the computation has genuinely
  // finished with zero results. While computing (initial load or a post-merge
  // recompute), show a loading affordance / keep existing content instead of
  // flashing "No duplicates".
  const isComputing = loading && clusters.length === 0;
  const isEmpty = !loading && clusters.length === 0;
  // A query that filters every cluster away — distinct from "nothing to merge".
  const noMatches = searching && visibleHigh.length === 0 && visibleLow.length === 0;

  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<ScrollView>(null);

  // Clear the query, blur the field, and drop the keyboard together — mirrors
  // the Circles search so clearing never leaves a focused, empty field behind.
  const dismissSearch = useCallback(() => {
    setQuery('');
    searchInputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  // Tapping the header title snaps the sheet back to the top (like tapping the
  // iOS status bar), handy after scrolling through a long list of clusters.
  const scrollToTop = () => scrollRef.current?.scrollTo({ y: 0, animated: true });

  // Open a single record's contact card. Stable so the memoized rows/cards
  // don't re-render on every parent render.
  const openPerson = useCallback((personId: string) => router.push(`/person/${personId}`), [router]);

  // Clear any live toast and its timer right now. Stable so it can seed a fresh
  // merge (dropping the previous merge's undo so a stale undo can never fire).
  const dismissToast = useCallback(() => {
    if (toastTimer.current) {
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
    setToast(null);
  }, []);

  // When an `undo` payload is present, keep the toast up longer (a real window
  // to tap Undo) and drop the stored payload on dismiss so a stale undo can
  // never fire after the toast is gone. Stable so the memoized cards' merge
  // callbacks (which depend on it) don't churn every render.
  const showToast = useCallback((message: string, undo?: MergeUndo, clusterKey?: string) => {
    setToast({ message, undo, clusterKey });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), undo ? UNDO_SNACKBAR_MS : SNACKBAR_MS);
  }, []);

  // Clear any pending auto-dismiss timer if the screen unmounts (e.g. the user
  // swipes the sheet closed) while a toast is up, so the timer can never fire a
  // setState on an unmounted screen or leave a stray timeout running.
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // Reverse the last per-cluster merge. Un-hide the optimistically-removed card
  // first, then reverse the DB change; the reactive recompute (driven by
  // `useDuplicateCandidates` on the coalesced bump) restores the cluster.
  const handleUndo = () => {
    const payload = toast?.undo;
    const key = toast?.clusterKey;
    dismissToast();
    if (key) restoreClusterKey(key);
    if (payload) void undoMerge(payload);
  };

  // One-time backfill: canonicalize every stored phone to E.164. Non-destructive
  // and idempotent, so it's safe to run repeatedly.
  const cleanUpPhones = useCallback(async () => {
    const changed = await normalizeAllPhones();
    showToast(
      changed > 0
        ? `Normalized ${changed} phone ${changed === 1 ? 'number' : 'numbers'}`
        : 'Phone numbers already tidy',
    );
  }, [showToast]);

  // Per-cluster merge: run it IMMEDIATELY (no confirm) and offer Undo. Shared by
  // the confident "Merge into one" and the suggested "Merge selected" actions.
  // Hides the card up front for a perceived-instant merge, reverting the hide if
  // nothing actually merged.
  const runClusterMerge = useCallback(
    async (ids: string[], keptName: string, clusterKey: string) => {
      if (ids.length < 2) return;
      const absorbed = ids.length - 1;
      const message = `Merged ${absorbed} ${absorbed === 1 ? 'record' : 'records'} into ${keptName}`;
      // Drop any toast from a prior merge up front so it can't sit over the list
      // (or block the next merge) while this one runs.
      dismissToast();
      // Hide the card (its Animated.View wrapper fades/collapses out) and show
      // the toast immediately — the Undo action is attached once the merge
      // resolves a moment later, so there's no perceived lag.
      removeClusterKey(clusterKey);
      showToast(message);
      const result = await mergePeopleWithUndo(ids);
      if (!result) {
        restoreClusterKey(clusterKey);
        dismissToast();
        return;
      }
      showToast(message, result.undo, clusterKey);
    },
    [dismissToast, removeClusterKey, restoreClusterKey, showToast],
  );

  // Confident cluster: an all-or-nothing merge of every record in it. Stable, and
  // takes the cluster so `ClusterCard` can pass a stable `onMerge` reference.
  const openClusterMerge = useCallback(
    (cluster: DuplicateCluster) =>
      runClusterMerge(cluster.people.map((p) => p.id), survivorName(cluster), cluster.key),
    [runClusterMerge],
  );

  // Suggested cluster: merge only the records the user left selected.
  const openSelectedMerge = useCallback(
    (ids: string[], keptName: string, clusterKey: string) =>
      runClusterMerge(ids, keptName, clusterKey),
    [runClusterMerge],
  );

  // Merge every checkbox-selected cluster in ONE batched pass: all the writes
  // happen first and the store is bumped exactly once at the end (see
  // `mergePeopleBatch`), so the whole selection costs a single duplicate rescan
  // instead of one per cluster — the antidote to per-merge slowness. Hides the
  // selected cards up front, disables the toolbar while running, clears the
  // selection, and reports a summary (partial failures are folded into the
  // count). No per-item Undo — large batches confirm first (see `onMergeSelected`).
  const runBatchMerge = useCallback(async () => {
    const keys = [...selectedKeys];
    const groups = keys
      .map((k) => clusterByKey.get(k))
      .filter((cl): cl is DuplicateCluster => !!cl && cl.people.length >= 2)
      .map((cl) => cl.people.map((p) => p.id));
    if (groups.length === 0) return;

    dismissToast();
    setBatchRunning(true);
    // Optimistically hide every selected card at once for a perceived-instant
    // merge; the single post-batch recompute reconciles the list.
    setRemovedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
    clearSelection();

    let result = { mergedGroups: 0, mergedRecords: 0, failedGroups: 0 };
    try {
      result = await mergePeopleBatch(groups);
    } finally {
      setBatchRunning(false);
    }

    if (result.mergedGroups > 0) {
      const g = result.mergedGroups;
      const failedNote = result.failedGroups > 0 ? ` (${result.failedGroups} skipped)` : '';
      showToast(`Merged ${g} ${g === 1 ? 'group' : 'groups'}${failedNote}`);
    } else {
      // Nothing merged — un-hide the cards we optimistically removed.
      setRemovedKeys((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
    }
  }, [selectedKeys, clusterByKey, dismissToast, showToast, clearSelection]);

  // Small selections merge immediately; a large (irreversible) batch confirms
  // first, mirroring the guarded "Merge all" bulk actions.
  const onMergeSelected = useCallback(() => {
    if (selectedCount === 0 || batchRunning) return;
    if (selectedCount >= BATCH_CONFIRM_THRESHOLD) setDialog({ kind: 'batch' });
    else void runBatchMerge();
  }, [selectedCount, batchRunning, runBatchMerge]);

  // Only the two BULK actions and the guarded batch confirm through the modal.
  const confirmDialog = async () => {
    const d = dialog;
    setDialog(null);
    if (!d) return;
    if (d.kind === 'batch') {
      await runBatchMerge();
    } else if (d.kind === 'all') {
      const merged = await mergeAllDuplicateCandidates();
      if (merged > 0) showToast(`Merged ${merged} ${merged === 1 ? 'group' : 'groups'}`);
    } else {
      const merged = await mergeAllSuggestedCandidates();
      if (merged > 0) showToast(`Merged ${merged} suggested ${merged === 1 ? 'group' : 'groups'}`);
    }
  };

  const dialogView =
    dialog?.kind === 'all'
      ? {
          title: `Merge all ${visibleHigh.length} ${
            visibleHigh.length === 1 ? 'group' : 'groups'
          }?`,
          message:
            `We'll merge every high-confidence duplicate group into a single contact each — keeping ` +
            `the strongest record in each and folding in every phone, email, photo, history and ` +
            `count. Low-confidence suggestions are left for you to review one by one. This can't be ` +
            `undone.`,
          confirmLabel: 'Merge all',
        }
      : dialog?.kind === 'suggested'
        ? {
            title: `Merge all ${visibleLow.length} suggested ${
              visibleLow.length === 1 ? 'match' : 'matches'
            }?`,
            message:
              `These are lower-confidence possible matches — some may be different people. Merging all ` +
              `of them at once can combine contacts that aren't actually the same, and this can't be ` +
              `undone. We recommend reviewing each instead.`,
            confirmLabel: 'Merge all anyway',
          }
        : dialog?.kind === 'batch'
          ? {
              title: `Merge ${selectedCount} selected ${selectedCount === 1 ? 'group' : 'groups'}?`,
              message:
                `We'll merge each selected group into a single contact — keeping the strongest record ` +
                `in each and folding in every phone, email, photo, history and count. This can't be ` +
                `undone.`,
              confirmLabel: `Merge ${selectedCount}`,
            }
          : null;

  // The batch toolbar is pinned to the bottom whenever there's a mergeable
  // cluster to act on. It stays put as the list scrolls (it's a sibling of the
  // ScrollView, not inside it) and is the entry point for "Select all", so it's
  // shown even before anything is selected — in that neutral state "Merge
  // selected" is simply disabled.
  const toolbarVisible = !isComputing && !isEmpty && selectableClusters.length > 0;

  const content = (
    <View style={styles.root}>
      {/* Fixed grabber pinned to the top of the sheet: always visible (unlike the
          title, which scrolls away) and taps to snap back to the top. */}
      <Grabber fixed onPress={scrollToTop} />

      <Screen contentStyle={styles.content} scrollRef={scrollRef}>
        <Pressable
          onPress={scrollToTop}
          accessibilityRole="button"
          accessibilityLabel="Scroll to top">
          <Eyebrow>Tidy up</Eyebrow>
          <Display style={styles.headline}>
            Clean up <DisplayEm>contacts</DisplayEm>.
          </Display>
        </Pressable>
        <Muted style={styles.subhead}>
          Choose how names read, tidy up phone numbers, and merge people who show up more than once —
          we&apos;ll keep every detail and reach-out from each.
        </Muted>

        <NameOrderSection />

        <Card padded={false} style={styles.phoneCard}>
          <View style={styles.phoneHeader}>
            <Title style={styles.phoneTitle}>Phone numbers</Title>
            <Muted style={styles.phoneSub}>
              Rewrite saved numbers to one clean format, e.g. +1 (604) 626-7072.
            </Muted>
          </View>
          <Pressable
            onPress={cleanUpPhones}
            style={styles.phoneButton}
            accessibilityRole="button">
            <Body style={styles.phoneButtonText}>Clean up phone numbers</Body>
          </Pressable>
        </Card>

        {isComputing ? (
          <Card style={styles.loadingCard}>
            <ActivityIndicator color={c.accent} />
            <Muted style={styles.loadingText}>Finding duplicates…</Muted>
          </Card>
        ) : isEmpty ? (
          <Card style={styles.emptyCard}>
            <Muted style={styles.emptyText}>
              Nothing to merge right now. We automatically combine high-confidence matches as you
              import — anything unclear shows up here for you to decide.
            </Muted>
          </Card>
        ) : (
          <>
            <View style={styles.search}>
              <Body style={styles.searchIcon}>⌕</Body>
              <TextInput
                ref={searchInputRef}
                value={query}
                onChangeText={setQuery}
                placeholder="Search people to merge"
                placeholderTextColor={styles.searchPlaceholder.color}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                onSubmitEditing={() => Keyboard.dismiss()}
                accessibilityLabel="Search people to merge"
                style={styles.searchInput}
              />
              {query.length > 0 ? (
                <Pressable
                  onPress={dismissSearch}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Clear search">
                  <Body style={styles.searchClear}>✕</Body>
                </Pressable>
              ) : null}
            </View>

            {noMatches ? (
              <Card style={styles.emptyCard}>
                <Muted style={styles.emptyText}>No matches for “{query.trim()}”.</Muted>
              </Card>
            ) : null}

            {visibleHigh.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Title style={styles.sectionTitle}>Confident matches</Title>
                  <Muted style={styles.sectionCount}>{visibleHigh.length}</Muted>
                </View>
                <Muted style={styles.sectionSub}>
                  Same name, left for you to confirm. Safe to merge together in one step.
                </Muted>

                {/* Bulk "Merge all" acts on the whole tier (the repo merges every
                    cluster regardless of this UI filter), so hide it while a
                    search is active to avoid merging clusters the user can't see. */}
                {searching ? null : (
                  <Pressable
                    onPress={() => setDialog({ kind: 'all' })}
                    style={styles.mergeAllBtn}
                    accessibilityRole="button">
                    <Body style={styles.mergeAllBtnText}>
                      Merge all ({visibleHigh.length}{' '}
                      {visibleHigh.length === 1 ? 'group' : 'groups'})
                    </Body>
                  </Pressable>
                )}

                <View style={styles.cards}>
                  {visibleHigh.map((cluster) => (
                    <Animated.View
                      key={cluster.key}
                      entering={FadeIn.duration(160)}
                      exiting={FadeOut.duration(180)}
                      layout={LinearTransition.duration(200)}>
                      <ClusterCard
                        cluster={cluster}
                        selected={selectedKeys.has(cluster.key)}
                        onToggleSelect={toggleSelect}
                        onMerge={openClusterMerge}
                        onOpenPerson={openPerson}
                      />
                    </Animated.View>
                  ))}
                </View>
              </View>
            ) : null}

            {visibleLow.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Title style={styles.sectionTitle}>Suggested — review each</Title>
                  <Muted style={styles.sectionCount}>{visibleLow.length}</Muted>
                </View>
                <Muted style={styles.sectionSub}>
                  Lower-confidence possible matches — like a calendar name next to a saved contact.
                  We won&apos;t merge these for you. Check each one and merge only if it&apos;s really
                  the same person.
                </Muted>

                {/* Same rationale as the confident tier: bulk-merge ignores the
                    filter, so hide it whenever a query is narrowing the list. */}
                {searching ? null : (
                  <Pressable
                    onPress={() => setDialog({ kind: 'suggested' })}
                    style={styles.mergeSuggestedBtn}
                    accessibilityRole="button">
                    <Body style={styles.mergeSuggestedBtnText}>
                      Merge all suggested ({visibleLow.length})
                    </Body>
                  </Pressable>
                )}

                <View style={styles.cards}>
                  {visibleLow.map((cluster) => (
                    <Animated.View
                      key={cluster.key}
                      entering={FadeIn.duration(160)}
                      exiting={FadeOut.duration(180)}
                      layout={LinearTransition.duration(200)}>
                      <SuggestedClusterCard
                        cluster={cluster}
                        selected={selectedKeys.has(cluster.key)}
                        onToggleSelect={toggleSelect}
                        onMerge={openSelectedMerge}
                        onOpenPerson={openPerson}
                      />
                    </Animated.View>
                  ))}
                </View>
              </View>
            ) : null}
          </>
        )}
        {/* Clearance so the pinned toolbar never covers the last card. */}
        {toolbarVisible ? <View style={styles.toolbarSpacer} /> : null}
      </Screen>

      {/* Sticky batch toolbar: pinned to the bottom of the sheet (a sibling of the
          ScrollView, so it never scrolls away). Neutral when nothing is selected
          — "Merge selected" disables and "Deselect all" greys out. */}
      {toolbarVisible ? (
        <View style={styles.toolbar}>
          <View style={styles.toolbarSelects}>
            <Pressable
              onPress={selectAll}
              disabled={allSelected}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Select all"
              accessibilityState={{ disabled: allSelected }}>
              <Body style={[styles.toolbarLink, allSelected && styles.toolbarLinkDisabled]}>
                Select all
              </Body>
            </Pressable>
            <Body style={styles.toolbarDivider}>·</Body>
            <Pressable
              onPress={clearSelection}
              disabled={selectedCount === 0}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Deselect all"
              accessibilityState={{ disabled: selectedCount === 0 }}>
              <Body
                style={[styles.toolbarLink, selectedCount === 0 && styles.toolbarLinkDisabled]}>
                Deselect all
              </Body>
            </Pressable>
          </View>
          <Pressable
            onPress={onMergeSelected}
            disabled={selectedCount === 0 || batchRunning}
            accessibilityRole="button"
            accessibilityLabel={`Merge selected (${selectedCount})`}
            accessibilityState={{ disabled: selectedCount === 0 || batchRunning, busy: batchRunning }}
            style={[
              styles.toolbarMergeBtn,
              (selectedCount === 0 || batchRunning) && styles.toolbarMergeBtnDisabled,
            ]}>
            {batchRunning ? (
              <ActivityIndicator color={c.white} size="small" />
            ) : (
              <Body style={styles.toolbarMergeBtnText}>Merge selected ({selectedCount})</Body>
            )}
          </Pressable>
        </View>
      ) : null}

      {/* Exactly one modal is ever mounted — see the `Dialog` union above. */}
      <ConfirmDialog
        visible={dialog !== null}
        title={dialogView?.title ?? ''}
        message={dialogView?.message}
        confirmLabel={dialogView?.confirmLabel}
        cancelLabel="Cancel"
        destructive
        onConfirm={confirmDialog}
        onCancel={() => setDialog(null)}
      />

      {toast ? (
        // The wrapper spans the bottom of the sheet but is `box-none`, so every
        // area around the pill passes touches straight through — the list stays
        // scrollable, the merge buttons stay tappable, and the grabber can still
        // swipe/close the sheet while the toast is up. Only the solid pill takes
        // taps (its message is `none`, so just the pill body + Undo are live),
        // which also stops taps on the toast leaking to the rows behind it.
        <View
          style={[styles.snackbarWrap, toolbarVisible && styles.snackbarWrapAboveToolbar]}
          pointerEvents="box-none">
          <View style={styles.snackbar} pointerEvents="auto">
            <Body style={styles.snackbarText} numberOfLines={2} pointerEvents="none">
              {toast.message}
            </Body>
            {toast.undo ? (
              <Pressable onPress={handleUndo} hitSlop={8} accessibilityRole="button">
                <Body style={styles.snackbarAction}>Undo</Body>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Duplicates">
        {content}
      </SidePanel>
    );
  }

  return content;
}

/**
 * The cluster-level selection checkbox shown in a card header. Tapping it toggles
 * whether the whole cluster is included in a batch "Merge selected". Reuses the
 * same checkbox visuals as the per-record rows so selection reads consistently.
 */
const ClusterSelectCheckbox = memo(function ClusterSelectCheckbox({
  selected,
  label,
  onToggle,
}: {
  selected: boolean;
  label: string;
  onToggle: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onToggle}
      hitSlop={8}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`Select ${label} for merge`}>
      <View style={[styles.checkbox, selected && styles.checkboxOn]}>
        {selected ? <Body style={styles.checkboxMark}>✓</Body> : null}
      </View>
    </Pressable>
  );
});

type ClusterProps = {
  cluster: DuplicateCluster;
  /** whether this cluster is checkbox-selected for a batch merge */
  selected: boolean;
  onToggleSelect: (key: string) => void;
  onMerge: (cluster: DuplicateCluster) => void;
  onOpenPerson: (id: string) => void;
};

const ClusterCard = memo(function ClusterCard({
  cluster,
  selected,
  onToggleSelect,
  onMerge,
  onOpenPerson,
}: ClusterProps) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const isLow = cluster.confidence === 'low';

  return (
    <Card style={[styles.cluster, isLow && styles.clusterLow, selected && styles.clusterSelected]}>
      <View style={styles.clusterHeader}>
        <ClusterSelectCheckbox
          selected={selected}
          label={displayName(cluster.name)}
          onToggle={() => onToggleSelect(cluster.key)}
        />
        <Title style={styles.clusterName} numberOfLines={1}>
          {displayName(cluster.name)}
        </Title>
        {isLow ? (
          <View style={styles.possibleBadge}>
            <Body style={styles.possibleBadgeText}>Possible match</Body>
          </View>
        ) : null}
        <Muted style={styles.clusterCount}>{cluster.people.length} records</Muted>
      </View>

      {isLow ? (
        <Muted style={styles.lowHint}>Not sure these are the same person — review carefully.</Muted>
      ) : null}

      <View style={styles.people}>
        {cluster.people.map((p) => (
          <CandidateRow key={p.id} person={p} onOpen={() => onOpenPerson(p.id)} />
        ))}
      </View>

      <Pressable
        onPress={() => onMerge(cluster)}
        style={({ pressed }) => [styles.mergeBtn, pressed && styles.mergeBtnPressed]}
        accessibilityRole="button">
        {({ pressed }) => (
          <Body style={[styles.mergeBtnText, pressed && styles.mergeBtnTextPressed]}>Merge</Body>
        )}
      </Pressable>
    </Card>
  );
});

type CandidateRowProps = {
  person: DuplicateCandidate;
  /** render a leading checkbox and make the whole row a selection toggle */
  selectable?: boolean;
  /** current selection state (only meaningful when `selectable`) */
  selected?: boolean;
  /** override the survivor flag — the live "Kept" record for the current selection */
  isKept?: boolean;
  onToggle?: () => void;
  /** open this record's contact card (tapping the row body) */
  onOpen?: () => void;
};

const CandidateRow = memo(function CandidateRow({
  person,
  selectable = false,
  selected = false,
  isKept,
  onToggle,
  onOpen,
}: CandidateRowProps) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const circleMap = useCircleMap();

  const facts: string[] = [];
  facts.push(circleMap[person.circle]?.label ?? person.circle);
  if (person.messageCount > 0) facts.push(`${person.messageCount} msgs`);
  if (person.emailCount > 0) facts.push(`${person.emailCount} emails`);
  facts.push(person.source);
  const detail = person.email || (person.phone ? formatPhonePretty(person.phone) : undefined);
  const kept = isKept ?? person.survivor;
  const dimmed = selectable && !selected;

  // The avatar + text block: tapping it always opens the contact card, whether
  // or not the row also carries a selection checkbox.
  const body = (
    <>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={34} />
      <View style={styles.personText}>
        <View style={styles.personNameRow}>
          <Title style={styles.personName} numberOfLines={1}>
            {displayName(person.name)}
          </Title>
          {kept ? (
            <View style={styles.keepBadge}>
              <Body style={styles.keepBadgeText}>Kept</Body>
            </View>
          ) : null}
          {person.circleLocked ? (
            <View style={styles.lockBadge}>
              <Body style={styles.lockBadgeText}>Locked</Body>
            </View>
          ) : null}
        </View>
        {detail ? (
          <Muted style={styles.personDetail} numberOfLines={1}>
            {detail}
          </Muted>
        ) : null}
        <Muted style={styles.personFacts} numberOfLines={1}>
          {facts.join(' · ')}
        </Muted>
      </View>
    </>
  );

  // Selectable (suggested-cluster) rows keep the checkbox as the selection
  // toggle; the body is a separate tap target that opens the card — so opening
  // and selecting never fight over the same press.
  if (selectable) {
    return (
      <View style={[styles.personRow, dimmed && styles.personRowDeselected]}>
        <Pressable
          onPress={onToggle}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected }}
          hitSlop={6}>
          <View style={[styles.checkbox, selected && styles.checkboxOn]}>
            {selected ? <Body style={styles.checkboxMark}>✓</Body> : null}
          </View>
        </Pressable>
        <Pressable
          style={styles.personBody}
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={`Open ${person.name}`}>
          {body}
        </Pressable>
      </View>
    );
  }

  return (
    <Pressable
      style={styles.personRow}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`Open ${person.name}`}>
      {body}
    </Pressable>
  );
});

type SuggestedProps = {
  cluster: DuplicateCluster;
  /** whether this cluster is checkbox-selected for a batch merge */
  selected: boolean;
  onToggleSelect: (key: string) => void;
  onMerge: (ids: string[], keptName: string, clusterKey: string) => void;
  onOpenPerson: (id: string) => void;
};

/**
 * A LOW-confidence ('suggested') cluster: each record is a selectable row so the
 * user can untick anyone who isn't the same person. All records start selected;
 * the action merges only the selected ids (min 2), with the "Kept" survivor
 * recomputed live to match what `mergePeopleTx` will choose.
 */
const SuggestedClusterCard = memo(function SuggestedClusterCard({
  cluster,
  selected,
  onToggleSelect,
  onMerge,
  onOpenPerson,
}: SuggestedProps) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  // Per-record selection WITHIN this suggested cluster (untick anyone who isn't
  // the same person). Distinct from the `selected` prop, which is this whole
  // cluster's checkbox state for a cross-list batch merge.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(cluster.people.map((p) => p.id)),
  );

  const toggle = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectedPeople = cluster.people.filter((p) => selectedIds.has(p.id));
  const survivorId = pickSurvivorId(selectedPeople);
  const canMerge = selectedPeople.length >= 2;

  const handleMerge = () => {
    if (!canMerge || !survivorId) return;
    const kept = cluster.people.find((p) => p.id === survivorId);
    onMerge(
      selectedPeople.map((p) => p.id),
      kept?.name ?? cluster.name,
      cluster.key,
    );
  };

  return (
    <Card style={[styles.cluster, styles.clusterLow, selected && styles.clusterSelected]}>
      <View style={styles.clusterHeader}>
        <ClusterSelectCheckbox
          selected={selected}
          label={displayName(cluster.name)}
          onToggle={() => onToggleSelect(cluster.key)}
        />
        <Title style={styles.clusterName} numberOfLines={1}>
          {displayName(cluster.name)}
        </Title>
        <View style={styles.possibleBadge}>
          <Body style={styles.possibleBadgeText}>Possible match</Body>
        </View>
        <Muted style={styles.clusterCount}>{cluster.people.length} records</Muted>
      </View>

      <Muted style={styles.lowHint}>
        Not sure these are the same person — untick anyone who doesn&apos;t belong, then merge the
        rest.
      </Muted>

      <View style={styles.people}>
        {cluster.people.map((p) => (
          <CandidateRow
            key={p.id}
            person={p}
            selectable
            selected={selectedIds.has(p.id)}
            isKept={p.id === survivorId}
            onToggle={() => toggle(p.id)}
            onOpen={() => onOpenPerson(p.id)}
          />
        ))}
      </View>

      <Pressable
        onPress={handleMerge}
        disabled={!canMerge}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canMerge }}
        style={({ pressed }) => [
          styles.mergeBtn,
          !canMerge && styles.mergeBtnDisabled,
          pressed && canMerge && styles.mergeBtnPressed,
        ]}>
        {({ pressed }) => (
          <Body
            style={[
              styles.mergeBtnText,
              !canMerge && styles.mergeBtnTextDisabled,
              pressed && canMerge && styles.mergeBtnTextPressed,
            ]}>
            Merge selected ({selectedPeople.length})
          </Body>
        )}
      </Pressable>
    </Card>
  );
});

const NAME_ORDER_OPTIONS: { key: NameOrder; label: string }[] = [
  { key: 'first-last', label: 'First Last' },
  { key: 'last-first', label: 'Last, First' },
];

/**
 * Live, non-destructive name-order control. Flips how names read everywhere in
 * the app (via the shared `useNameOrder` store) without touching stored data.
 */
const NameOrderSection = memo(function NameOrderSection() {
  const styles = useThemedStyles(makeStyles);
  const { order, setOrder } = useNameOrder();
  return (
    <Card padded={false} style={styles.normalizeCard}>
      <View style={styles.normalizeHeader}>
        <Title style={styles.normalizeTitle}>Name order</Title>
        <Muted style={styles.normalizeSub}>
          How names read across the app — display only, your saved contacts don&apos;t change.
        </Muted>
      </View>
      <View style={styles.segments}>
        {NAME_ORDER_OPTIONS.map((opt) => {
          const active = order === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => setOrder(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[styles.segment, active && styles.segmentActive]}>
              <Body style={[styles.segmentText, active && styles.segmentTextActive]}>
                {opt.label}
              </Body>
            </Pressable>
          );
        })}
      </View>
    </Card>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    normalizeCard: {
      overflow: 'hidden',
      marginBottom: Spacing.xl,
    },
    normalizeHeader: {
      paddingHorizontal: 15,
      paddingTop: 14,
      paddingBottom: 4,
      gap: 3,
    },
    normalizeTitle: {
      fontSize: 15,
    },
    normalizeSub: {
      fontSize: 12.5,
      color: c.muted,
    },
    segments: {
      flexDirection: 'row',
      gap: 8,
      paddingHorizontal: 15,
      paddingTop: 8,
      paddingBottom: 15,
    },
    segment: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 9,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    segmentActive: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    segmentText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    segmentTextActive: {
      color: c.white,
    },
    phoneCard: {
      overflow: 'hidden',
      marginBottom: Spacing.xl,
    },
    phoneHeader: {
      paddingHorizontal: 15,
      paddingTop: 14,
      paddingBottom: 4,
      gap: 3,
    },
    phoneTitle: {
      fontSize: 15,
    },
    phoneSub: {
      fontSize: 12.5,
      color: c.muted,
    },
    phoneButton: {
      alignItems: 'center',
      marginHorizontal: 15,
      marginTop: 8,
      marginBottom: 15,
      paddingVertical: 11,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    phoneButtonText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      marginBottom: Spacing.lg,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    searchIcon: {
      fontSize: 17,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchInput: {
      flex: 1,
      paddingVertical: 11,
      fontSize: 15,
      color: c.ink,
    },
    searchClear: {
      fontSize: 14,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    emptyCard: {
      marginTop: Spacing.sm,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    loadingCard: {
      marginTop: Spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
    },
    loadingText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    section: {
      marginBottom: Spacing.xl,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 8,
    },
    sectionTitle: {
      fontSize: 16,
    },
    sectionCount: {
      fontSize: 13,
      color: c.faint,
    },
    sectionSub: {
      marginTop: 4,
      marginBottom: Spacing.md,
      fontSize: 12.5,
      lineHeight: 18,
      color: c.muted,
    },
    mergeAllBtn: {
      alignItems: 'center',
      paddingVertical: 13,
      marginBottom: Spacing.md,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    mergeAllBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    mergeSuggestedBtn: {
      alignItems: 'center',
      paddingVertical: 12,
      marginBottom: Spacing.md,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.accent,
      borderStyle: 'dashed',
      backgroundColor: c.surface,
    },
    mergeSuggestedBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.accent,
    },
    cards: {
      gap: 12,
    },
    cluster: {
      gap: 12,
      paddingVertical: 14,
      paddingHorizontal: 14,
    },
    clusterLow: {
      backgroundColor: c.surfaceAlt,
      borderWidth: 1,
      borderColor: c.border,
      borderStyle: 'dashed',
    },
    clusterSelected: {
      borderWidth: 1,
      borderStyle: 'solid',
      borderColor: c.accent,
    },
    possibleBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.surface,
    },
    possibleBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.muted,
    },
    lowHint: {
      fontSize: 12,
      color: c.faint,
      marginTop: -4,
    },
    clusterHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    clusterName: {
      flex: 1,
      fontSize: 15,
    },
    clusterCount: {
      fontSize: 12,
      color: c.faint,
    },
    people: {
      gap: 12,
    },
    personRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    personBody: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    personRowDeselected: {
      opacity: 0.42,
    },
    checkbox: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    checkboxMark: {
      color: c.white,
      fontSize: 13,
      lineHeight: 16,
      fontWeight: '700',
    },
    personText: {
      flex: 1,
      gap: 2,
    },
    personNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    personName: {
      flexShrink: 1,
      fontSize: 14,
    },
    keepBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    keepBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.accent,
    },
    lockBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
    },
    lockBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.muted,
    },
    personDetail: {
      fontSize: 12,
    },
    personFacts: {
      fontSize: 11,
      color: c.faint,
    },
    mergeBtn: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    mergeBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    mergeBtnPressed: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    mergeBtnTextPressed: {
      color: c.white,
    },
    mergeBtnDisabled: {
      opacity: 0.5,
    },
    mergeBtnTextDisabled: {
      color: c.muted,
    },
    // Clearance at the end of the scroll content so the pinned toolbar can't sit
    // over the last card.
    toolbarSpacer: {
      height: 76,
    },
    // Pinned batch toolbar: absolute at the bottom of the sheet (sibling of the
    // ScrollView) so it never scrolls away.
    toolbar: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingHorizontal: Spacing.lg,
      paddingTop: 12,
      paddingBottom: 28,
      borderTopWidth: 1,
      borderTopColor: c.border,
      backgroundColor: c.surface,
    },
    toolbarSelects: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    toolbarLink: {
      fontSize: 13,
      fontWeight: '600',
      color: c.accent,
    },
    toolbarLinkDisabled: {
      color: c.faint,
    },
    toolbarDivider: {
      fontSize: 13,
      color: c.faint,
    },
    toolbarMergeBtn: {
      minWidth: 168,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    toolbarMergeBtnDisabled: {
      backgroundColor: c.borderStrong,
    },
    toolbarMergeBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    // Transparent, `box-none` positioning layer: it defines where the toast
    // sits but never captures touches, so the page stays interactive around it.
    snackbarWrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      bottom: 40,
      flexDirection: 'row',
      alignItems: 'center',
    },
    // When the batch toolbar is pinned at the bottom, lift the toast above it so
    // the two never overlap.
    snackbarWrapAboveToolbar: {
      bottom: 96,
    },
    // The visible pill itself. Solid (`pointerEvents="auto"`) so taps land on it
    // rather than leaking to the cluster rows behind it.
    snackbar: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    snackbarText: {
      flex: 1,
      color: c.bg,
      fontSize: 13.5,
    },
    snackbarAction: {
      color: c.accentSoft,
      fontSize: 14,
      fontWeight: '700',
    },
  });
