import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { CircleConflictResolver } from '@/components/CircleConflictResolver';
import { CircleStructureChoice } from '@/components/CircleStructureChoice';
import { Screen } from '@/components/Screen';
import { SyncSummary } from '@/components/SyncSummary';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import type { FullDbServerHandle } from '@/lib/full-db-server.native';
import {
  commitDeviceSync,
  computeDeviceMerge,
  computeDeviceSync,
  ingestFullDbFromLan,
  requestPeerConverge,
  startFullDbServer,
} from '@/lib/db-handoff';
import { runBatched } from '@/data/store';
import { parseHostsParam } from '@/lib/full-db-wire';
import { seedMergedDigestForFreshPair } from '@/lib/paired-callhome';
import { noteDevicePaired } from '@/lib/store-review';
import { markSyncSuccess } from '@/lib/sync-recency';
import { writePairedDesktop } from '@/lib/paired-desktop';
import { CIRCLE_RESOLUTION_ALL } from '@/lib/db-merge';
import type { CircleConflict, CircleResolution, DbSnapshot, MergeResult, MergeStats, SyncSide } from '@/lib/db-merge';
import { importMessagesFromMac } from '@/lib/messages-handoff';
import { recordDeviceSync } from '@/lib/sync-history';

/**
 * Closed-loop convergence status shown on the sync summary:
 *  - `pending` — this device merged; the peer is being brought to the same union.
 *  - `ok`      — BOTH devices now hold the union (automatic return hop succeeded).
 *  - `manual`  — the return hop couldn't run automatically; guide the user to finish on the peer.
 */
type ConvergeStatus = 'pending' | 'ok' | 'manual';

/**
 * How long the scanner keeps serving its merged union AFTER triggering the peer converge, so the
 * desktop (which ACKs `/sync-converge` and THEN pulls our `/db.sqlite` async) can finish pulling even
 * once the user has left this screen. A LAN full-DB transfer is fast; this window is deliberately
 * generous so a large DB (thousands of people) still completes before we stop serving.
 */
const CONVERGE_SERVE_GRACE_MS = 60_000;

type Phase =
  | { status: 'confirm-fulldb' }
  | { status: 'connecting' }
  | { status: 'done'; added: number; updated: number }
  | { status: 'done-fulldb' }
  // Leading step of "Sync devices": the union has been COMPUTED (not yet applied); show what it will
  // do, then advance to the resolver (conflicts) or finalize (none). Carries the conflicts so the
  // button can hand them straight to `sync-resolve` without recomputing.
  | { status: 'sync-summary'; imported: number; enriched: number; conflicts: CircleConflict[] }
  // The upfront circle-structure decision, shown when the two devices grouped some people differently.
  // Choosing a device applies that whole-device grouping and skips the per-person list; "decide per
  // person" falls through to `sync-resolve`. Carries each device's circle list so the screen renders
  // from the phase (never reads the `syncData` ref during render).
  | {
      status: 'sync-structure';
      conflicts: CircleConflict[];
      localCircles: DbSnapshot['circles'];
      remoteCircles: DbSnapshot['circles'];
    }
  | { status: 'sync-resolve'; conflicts: CircleConflict[] }
  // `finishing` is true from the optimistic advance UNTIL the deferred heavy commit
  // (`commitDeviceSync`, a multi-second synchronous SQLite transaction on a large union) has run. The
  // JS thread is blocked for that whole transaction, so a "Done" tap during it would sit dead in the
  // queue — the reported "tap Done, nothing happens for ages" freeze. While `finishing`, the primary
  // action shows a disabled "Finishing…" instead, so the user gets honest feedback and can't dead-tap
  // it; it flips to an instant "Done" the moment the commit completes and the thread is free again.
  | { status: 'sync-done'; stats: MergeStats; converge: ConvergeStatus; finishing: boolean }
  | { status: 'error'; message: string };

function resultMessage(added: number, updated: number): string {
  if (added > 0) return `Imported ${added} ${added === 1 ? 'person' : 'people'} from Messages`;
  if (updated > 0) return `Updated ${updated} ${updated === 1 ? 'person' : 'people'}`;
  return 'No new people in that export';
}

/**
 * Always state plainly what happened to CIRCLES after a sync — never a silent mystery — and reflect
 * WHICH structure choice was applied. The counts make the choice self-evident: all-local reads as
 * "kept this phone's grouping", all-remote as "used your other device's grouping", and a mix as a
 * per-person decision. "Every circle kept" reinforces that the union is non-destructive regardless of
 * the choice. Tolerant of older payloads without the counts.
 */
function circleSummary(stats: MergeStats): string {
  const diff = stats.circleDifferences ?? 0;
  if (diff === 0) return 'Circles: both devices already agreed — every circle kept.';
  const kept = stats.circlesKeptLocal ?? 0;
  const fromOther = stats.circlesFromRemote ?? 0;
  const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
  if (fromOther === 0) return `Circles: kept this phone's grouping for ${people(kept)} — every circle kept.`;
  if (kept === 0) return `Circles: used your other device's grouping for ${people(fromOther)} — every circle kept.`;
  return `Circles: kept this phone's grouping for ${people(kept)} · used your other device's for ${people(fromOther)} — every circle kept.`;
}

/**
 * Deep-link target for the handoff QR/link `…/import?host=…&port=…&token=…&mode=…`
 * (expo-router auto-registers it as `/import`). The pairing/sync + full-DB QR now
 * encodes the `https://thedunbar.app/import?…` UNIVERSAL LINK (so a no-app scan
 * degrades gracefully to the App Store); `+native-intent` normalises both that and
 * the legacy `dunbar://import?…` custom scheme to this route with the SAME params.
 * Fetches the CSV the Mac helper is serving on the LAN and imports it (or, per
 * `mode`, pulls the full DB / runs the sync-devices union); all heavy lifting lives
 * in `messages-handoff.ts` / `db-handoff.ts`.
 */
export default function ImportFromMac() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const { host, port, token, mode, hosts } = useLocalSearchParams<{
    host?: string;
    port?: string;
    token?: string;
    mode?: string;
    hosts?: string;
  }>();

  const isFullDb = mode === 'fulldb';
  // Non-destructive "Sync devices": pull the other device's snapshot, compute the UNION, ask ONLY
  // about circle conflicts, then apply the merge locally. Distinct from the destructive full-DB
  // mirror (`mode=fulldb`), which overwrites everything.
  const isSync = mode === 'syncdevices';
  // Full-DB mirror OVERWRITES everything on this phone (contacts, circles, notes, touchpoints), so it
  // must NOT run automatically on a scan — it starts on an explicit destructive confirmation. Sync
  // devices and the safe routine message/CSV import both run immediately on mount.
  const [phase, setPhase] = useState<Phase>(
    isFullDb ? { status: 'confirm-fulldb' } : { status: 'connecting' },
  );

  // The pulled peer snapshot + local snapshot from the union computation, held so a conflict
  // resolution can re-merge and apply WITHOUT re-fetching. `digest` is the digest of the EXACT
  // `/sync-snapshot.json` body we pulled (from `computeDeviceSync`) — carried so a completed pairing can
  // seed the call-home probe with the same value a later `/sync-digest.json` will report (see
  // `seedProbeDigest`).
  const syncData = useRef<{ local: DbSnapshot; remote: DbSnapshot; digest: string } | null>(null);

  // The coords the peer snapshot was actually pulled from — the QR host, or the mDNS-discovered one
  // when the QR host was unreachable. The convergence return hop targets THIS (reachable) host, so a
  // stale QR IP that we recovered from via mDNS doesn't then break the closed loop. Seeded from the QR
  // params and overwritten once `computeDeviceSync` reports what it resolved.
  const resolvedCoords = useRef<{ host: string; port: number | string; token: string }>({
    host: host ?? '',
    port: port ?? '',
    token: token ?? '',
  });

  // A short-lived LAN server this (scanner) device stands up AFTER merging, so the peer can pull our
  // union and converge. Kept in a ref to stop it on unmount / when the screen is dismissed.
  const scannerServer = useRef<FullDbServerHandle | null>(null);
  // Deferred teardown timer. The desktop ACKs `/sync-converge` BEFORE it pulls our `/db.sqlite`
  // (dbServe.js answers 200, then fetches async), so `requestPeerConverge` resolves — and the user may
  // tap "Done" — while the desktop's pull of our (possibly multi-MB) union is still in flight. Tearing
  // this server down on unmount would abort that pull and leave the desktop at its PRE-sync count (the
  // "nothing reaches the desktop / stuck at N" bug). So once we've triggered a converge we keep serving
  // for a grace window instead of stopping on unmount, and let this timer close it afterward.
  const scannerStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopScannerServer = () => {
    if (scannerStopTimer.current) {
      clearTimeout(scannerStopTimer.current);
      scannerStopTimer.current = null;
    }
    try {
      if (scannerServer.current) console.log('[sync] scanner LAN server stopping (grace window closed / no converge)');
      scannerServer.current?.stop();
    } catch {
      // already stopped
    }
    scannerServer.current = null;
  };
  useEffect(
    () => () => {
      // If a converge grace window is active, DON'T stop here — the scheduled timer tears the server
      // down after the desktop has had time to finish pulling. Only stop immediately when no converge
      // is in flight (e.g. the user backed out before syncing), so we never leak the server.
      if (scannerStopTimer.current) return;
      try {
        scannerServer.current?.stop();
      } catch {
        // already stopped
      }
    },
    [],
  );

  // Pairing is now AUTOMATIC (no opt-in prompt): a successful connect+converge always persists the
  // pairing so the phone can auto-call-home on open from then on. Native-only (web has no on-device
  // pairing record) and idempotent — a re-pair of an already-paired device just refreshes the record.
  //
  // Returns whether a pairing record was actually WRITTEN, which is also the review prompt's first
  // precondition (see the `noteDevicePaired` call below). Both early returns are real non-pairings:
  // the desktop's embedded web export keeps no on-device record, and a scan with no token never had
  // a peer to pair with.
  const persistPairing = (): boolean => {
    if (Platform.OS === 'web') return false;
    const { host, port, token } = resolvedCoords.current;
    if (!token) return false;
    writePairedDesktop({ host: host ? String(host) : null, port, token: String(token), peerLabel: 'your Mac' });
    return true;
  };

  // Prime the paired call-home DIGEST PROBE right after a fresh pairing's first merge+apply. Without
  // this, a brand-new pairing leaves `paired_desktop.last_merged_digest` NULL, so the FIRST automatic
  // call-home can't probe and must do a full ~23.9MB seeding pull before the fast-path can ever engage.
  // Seeds the digest of the EXACT body we just pulled (`syncData.current.digest`) — the same value
  // `/sync-digest.json` reports — into both the in-memory memo and the persisted pairing column, so the
  // very next call-home (including the first after a cold start) can skip the pull when the Mac hasn't
  // moved. Native + paired only (mirrors `persistPairing`, and MUST run after it so the `isPaired()`
  // guard passes); a no-op without a digest (older compute path).
  const seedProbeDigest = () => {
    if (Platform.OS === 'web') return;
    const digest = syncData.current?.digest;
    if (!digest) return;
    seedMergedDigestForFreshPair(digest);
  };

  // Guards the async apply against a double-submit: once an apply path has advanced the UI, a second
  // tap (the resolver/structure/summary button before it unmounts, or a repeated mount) must NOT
  // commit the union a second time. Set on the FIRST advance; never reset (no path returns to a
  // pre-apply screen after advancing).
  const applying = useRef(false);

  /**
   * OPTIMISTIC ADVANCE. Split from the old synchronous `closeLoop` so the heavy local write never
   * blocks the tap:
   *  1. Advance immediately — land on the "Devices combined" summary with the real (already-computed)
   *     counts on the very next frame.
   *  2. AFTER paint (`requestAnimationFrame`, since `InteractionManager` is deprecated in this RN),
   *     run the heavy synchronous DB commit and then the convergence return hop.
   * `result` is the PURE merge (see {@link computeDeviceMerge}) — its `.merged` snapshot is what we
   * commit; nothing has touched the local DB yet when we advance.
   */
  const applyAndCloseLoop = (result: MergeResult) => {
    if (applying.current) return;
    applying.current = true;
    // 1) Optimistic advance BEFORE the write: the user lands on the accurate "combined" summary on the
    //    next frame instead of staring at a frozen resolver while ~thousands of rows are upserted.
    //    `finishing: true` marks the commit as still in flight so the primary action renders as a
    //    disabled "Finishing…" (see the sync-done footer) rather than a "Done" the user can dead-tap
    //    while the transaction blocks the JS thread.
    setPhase({ status: 'sync-done', stats: result.stats, converge: 'pending', finishing: true });
    const settle = (converge: ConvergeStatus) =>
      setPhase((p) => (p.status === 'sync-done' ? { ...p, converge } : p));
    // 2) Defer the heavy commit + converge to after paint.
    requestAnimationFrame(() => {
      // Whether the union actually committed (vs. a best-effort bookkeeping write throwing after it).
      let committed = false;
      // Written inside the batch below; read by the async converge closure (the review-prompt gate).
      let paired = false;
      try {
        // Coalesce the WHOLE post-paint settle burst into ONE store bump. `commitDeviceSync` (the union
        // upsert), `persistPairing`, and `seedProbeDigest` each bump the reactive store, and because a
        // single bump fans out to EVERY mounted `useDbValue` loader, these back-to-back synchronous
        // bumps multiply across the loader set into 40+ value-applies in one microtask window — which
        // trips the `use-dunbar-data` loop-breaker (it then SKIPS applies, leaving screens showing
        // pre-sync data until the next change) and files a false `db-value-runaway` Sentry report whose
        // writer stack points right back here. `runBatched` collapses them into a single reload — the
        // idiomatic tool for "a merge that touches many rows re-renders subscribers just once."
        runBatched(() => {
          // The heavy synchronous SQLite transaction — now off the critical path of the tap.
          commitDeviceSync(result.merged);
          committed = true;
          // Pairing is automatic: the connect+converge succeeded and the union is committed, so ALWAYS
          // persist the pairing now (no separate opt-in). From here the phone auto-calls-home on open.
          paired = persistPairing();
          // …and seed the call-home digest probe from the body we just merged, so that first auto-call-
          // home can take the cheap `/sync-digest.json` fast path instead of a full seeding pull. Must
          // follow `persistPairing` (the persisted write is guarded by `isPaired()`).
          seedProbeDigest();
        });
      } catch (err) {
        if (!committed) {
          // A failed LOCAL commit must never read as "Devices combined": surface it. (This path was
          // previously unguarded — throwing here used to escape into the void.)
          const message =
            err instanceof Error ? err.message : 'Something went wrong saving the combined data.';
          setPhase({ status: 'error', message });
          return;
        }
        // The union committed; only a best-effort bookkeeping write (pairing / digest seed) threw. Keep
        // the "Devices combined" success — the data IS saved — and fall through. (Previously these ran
        // outside any try, so such a throw escaped the rAF as an unhandled error.)
      }
      // The heavy transaction is done and the JS thread is free again, so the primary action can flip
      // from the disabled "Finishing…" to an instant, tappable "Done" (converge continues async in the
      // background — it's network I/O, never blocks the thread, so it must NOT gate the button).
      setPhase((p) => (p.status === 'sync-done' ? { ...p, finishing: false } : p));
      // Record "we just synced successfully" into the SHARED signal the call-home hook + unreachable
      // notice read. This is the key fix for the false "Couldn't reach your Mac" right after pairing: the
      // Mac's single-threaded LAN server is still finishing this converge's heavy merge, so a call-home
      // fired seconds later can't answer the ~3s probe. Marking success here throttles that immediate
      // re-probe (foregroundDueForSync) and suppresses the false notice for the grace window — we KNOW
      // the Mac is there, we literally just synced with it. (In-memory recency state only — no store
      // bump — so it stays outside the batch above.)
      markSyncSuccess();
      // Record the sync in Settings ▸ Import history — only once the union is actually committed, so
      // success only, exactly one row per user-initiated sync, and never the peer's converge leg.
      // Deltas are measured against the PRE-merge local snapshot. Fire-and-forget and self-contained.
      try {
        void recordDeviceSync(syncData.current?.local, result.merged);
      } catch {
        // Logging is not the sync.
      }
      // Close the loop so the PEER also lands on the union:
      //  - Desktop app view (web): the Electron main process drives convergence; ping the bridge it
      //    installed (`__dunbarSyncApplied`) to serve our union + trigger the phone's re-pull.
      //  - Phone (native scan): stand up our own LAN server (now serving the union) and call the
      //    desktop's `/sync-converge`, handing back our coords. Falls back to a guided manual step if
      //    the peer is unreachable or on an older build without the converge endpoint.
      void (async () => {
        try {
          if (Platform.OS === 'web') {
            const bridge = (globalThis as { __dunbarSyncApplied?: () => void }).__dunbarSyncApplied;
            if (typeof bridge === 'function') {
              bridge();
              settle('ok');
            } else {
              settle('manual');
            }
            return;
          }
          const handle = await startFullDbServer();
          scannerServer.current = handle;
          if (!handle.host) {
            settle('manual');
            return;
          }
          const ok = await requestPeerConverge(
            resolvedCoords.current,
            { host: handle.host, port: handle.port, token: handle.token },
          );
          // The ack (`ok`) only means the desktop RECEIVED the converge trigger — it pulls our union
          // asynchronously afterwards. Keep serving for a grace window (well past this screen's
          // lifecycle) so that pull completes even if the user taps Done immediately; the desktop's
          // fetch is a fast LAN transfer, so this is generous. Then close the server so it doesn't
          // linger on the LAN.
          if (ok) {
            console.log(
              `[sync] converge acked — keeping scanner LAN server alive ${CONVERGE_SERVE_GRACE_MS}ms so the desktop can finish pulling our union`,
            );
            scannerStopTimer.current = setTimeout(stopScannerServer, CONVERGE_SERVE_GRACE_MS);
          } else {
            console.warn('[sync] converge NOT acked — stopping scanner LAN server now (guide user to finish on the other device)');
            stopScannerServer();
          }
          settle(ok ? 'ok' : 'manual');
          // The pairing is complete END TO END: committed here, persisted as a pairing, and the Mac
          // has taken our union too. Only now is the screen a clean success rather than an instruction
          // to go finish up elsewhere, so only now may it spend a review ask. Fire-and-forget; the
          // cooldown, the yearly cap and the day-one guard all live in `@/lib/store-review`.
          if (ok && paired) noteDevicePaired();
        } catch {
          stopScannerServer();
          settle('manual');
        }
      })();
    });
  };

  // Single-use helper: run the message import exactly once per mount even if the router re-renders
  // with the same params. Full-DB never auto-runs here (see `runFullDbMirror`); sync runs below.
  const started = useRef(false);
  useEffect(() => {
    if (isFullDb || isSync) return;
    if (started.current) return;
    started.current = true;
    let active = true;
    (async () => {
      try {
        const { added, updated } = await importMessagesFromMac({ host, port, token });
        if (active) setPhase({ status: 'done', added, updated });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong importing from your Mac.';
        if (active) setPhase({ status: 'error', message });
      }
    })();
    return () => {
      active = false;
    };
  }, [host, port, token, isFullDb, isSync]);

  // Sync devices: pull + union on mount (once). No confirmation needed — the merge is non-destructive
  // by construction (union, never blind overwrite). If circles conflict, drop into the resolver;
  // otherwise apply immediately.
  const startedSync = useRef(false);
  useEffect(() => {
    if (!isSync || startedSync.current) return;
    startedSync.current = true;
    let active = true;
    (async () => {
      try {
        const { result, remote, local, resolved, digest } = await computeDeviceSync({
          host: host ?? '',
          port: port ?? '',
          token: token ?? '',
          // Additional candidate LAN IPs the desktop offered (`hosts=ip1,ip2,…`); tried on the primary
          // host's network failure before mDNS. Absent on old-desktop QRs → [] (back-compat).
          hosts: parseHostsParam(hosts),
        });
        syncData.current = { local, remote, digest };
        // Prefer the coords the snapshot was actually pulled from (QR host, or the mDNS-discovered one
        // when the QR host was unreachable); keep the QR seed if none was reported.
        if (resolved) resolvedCoords.current = resolved;
        if (!active) return;
        // ONE final screen, not two. When there are circle conflicts, the summary is a genuine REVIEW
        // step before the resolver (its button reads "Review circle choices"), so keep it. When there
        // are NONE, the pre-apply summary ("Everything's up to date") followed by the post-converge
        // "Both devices combined" screen were two sequential success screens for a single action — so
        // apply the (non-destructive) union straight away and land only on the accurate final screen.
        if (result.conflicts.length > 0) {
          setPhase({
            status: 'sync-summary',
            imported: result.stats.peopleImported,
            enriched: result.stats.peopleDeduped,
            conflicts: result.conflicts,
          });
        } else {
          // The pure union was already computed by `computeDeviceSync`; advance optimistically and
          // defer the local commit + converge to after paint (no re-merge needed).
          applyAndCloseLoop(result);
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong syncing your devices.';
        if (active) setPhase({ status: 'error', message });
      }
    })();
    return () => {
      active = false;
    };
  }, [host, port, token, hosts, isSync]);

  // Advance from the leading summary step. With circle differences → the UPFRONT structure decision
  // (which device's grouping wins), which itself can fall through to the per-person resolver. Without
  // → apply the union now and close the convergence loop. Apply happens on every path — never skipped.
  const advanceFromSummary = (conflicts: CircleConflict[]) => {
    const data = syncData.current;
    if (conflicts.length > 0) {
      // Carry each device's circle list into the phase so the structure screen renders from state
      // rather than reading the `syncData` ref during render.
      setPhase({
        status: 'sync-structure',
        conflicts,
        localCircles: data?.local.circles ?? [],
        remoteCircles: data?.remote.circles ?? [],
      });
      return;
    }
    if (!data) return;
    // Compute the pure union synchronously (cheap), advance the UI, then commit after paint.
    applyAndCloseLoop(computeDeviceMerge(data.local, data.remote));
  };

  // Apply a whole-device circle grouping from the upfront decision: a GLOBAL resolution forces every
  // disagreement to the chosen side (a per-person pick would still beat it, but there are none here),
  // so the user never sees the per-person list. The union of circle DEFINITIONS is identical either
  // way; only assignments differ. Then close the convergence loop.
  const chooseStructure = (side: SyncSide) => {
    const data = syncData.current;
    if (!data) return;
    // Compute the pure union with the whole-device resolution synchronously (cheap), advance the UI,
    // then commit after paint.
    applyAndCloseLoop(computeDeviceMerge(data.local, data.remote, { [CIRCLE_RESOLUTION_ALL]: side }));
  };

  // Commit the union with the user's circle choices, then land on the summary. Advances optimistically:
  // the pure merge is computed now (cheap) and the UI moves on; the heavy local write runs after paint.
  const resolveSyncConflicts = (resolution: CircleResolution) => {
    const data = syncData.current;
    if (!data) return;
    applyAndCloseLoop(computeDeviceMerge(data.local, data.remote, resolution));
  };

  // Kick off the destructive full-DB overwrite, only after the user explicitly confirms. Runs at most
  // once. The reload restarts the JS bundle (reopening the DB + re-running migrations), so code after
  // `ingestFullDbFromLan` rarely runs — set an interim state in case the reload is deferred/injected.
  const started_fulldb = useRef(false);
  const runFullDbMirror = () => {
    if (started_fulldb.current) return;
    started_fulldb.current = true;
    setPhase({ status: 'connecting' });
    (async () => {
      try {
        await ingestFullDbFromLan({ host: host ?? '', port: port ?? '', token: token ?? '' });
        setPhase({ status: 'done-fulldb' });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong mirroring the database.';
        setPhase({ status: 'error', message });
      }
    })();
  };

  // Dismiss reliably in both launch modes: when opened via deep link while the
  // app is already running there's history to pop; when the deep link cold-starts
  // the app the stack only holds this route, so fall back to entering the tabs.
  const done = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/today');
    }
  };

  // The summary owns its own copy + primary action, so short-circuit here (step 1 of Sync devices).
  if (phase.status === 'sync-summary') {
    const hasConflicts = phase.conflicts.length > 0;
    return (
      <Screen scroll={false} contentStyle={styles.content}>
        <SyncSummary
          imported={phase.imported}
          enriched={phase.enriched}
          primaryLabel={hasConflicts ? 'Review circle choices' : 'Done'}
          trailingArrow={hasConflicts}
          onPrimary={() => advanceFromSummary(phase.conflicts)}
        />
      </Screen>
    );
  }

  // The upfront circle-structure decision owns the whole screen (its own actions), so short-circuit
  // here. Choosing a device applies + finalizes; "Decide per person" advances to the resolver.
  if (phase.status === 'sync-structure') {
    return (
      <Screen contentStyle={styles.resolveContent}>
        <CircleStructureChoice
          localCircles={phase.localCircles}
          remoteCircles={phase.remoteCircles}
          affected={phase.conflicts.length}
          onChoose={chooseStructure}
          onDecidePerPerson={() => setPhase({ status: 'sync-resolve', conflicts: phase.conflicts })}
          onCancel={done}
        />
      </Screen>
    );
  }

  // The conflict resolver owns the whole screen (its own scroll + actions), so short-circuit here.
  if (phase.status === 'sync-resolve') {
    return (
      <Screen contentStyle={styles.resolveContent}>
        <CircleConflictResolver conflicts={phase.conflicts} onResolve={resolveSyncConflicts} onCancel={done} />
      </Screen>
    );
  }

  return (
    <Screen scroll={false} contentStyle={styles.content}>
      <View style={styles.top}>
        {phase.status === 'confirm-fulldb' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Full database</Eyebrow>
            <Display style={styles.headline}>
              Replace <DisplayEm>everything</DisplayEm> on this phone?
            </Display>
            <Body style={styles.body}>
              This ERASES the contacts, circles, notes, and touchpoints on this phone and replaces them
              with your other device&apos;s database. There&apos;s no undo. To just add people from a
              source, use a regular import instead.
            </Body>
          </View>
        ) : phase.status === 'connecting' ? (
          <>
            <ActivityIndicator size="large" color={c.accent} />
            <View style={styles.copy}>
              <Eyebrow>
                {mode === 'fulldb' ? 'Full database' : isSync ? 'Pair devices' : 'Messaging and Social'}
              </Eyebrow>
              <Display style={styles.headline}>
                {mode === 'fulldb' ? (
                  <>
                    Mirroring your <DisplayEm>database.</DisplayEm>
                  </>
                ) : isSync ? (
                  <>
                    Pairing your <DisplayEm>devices.</DisplayEm>
                  </>
                ) : (
                  <>
                    Importing from your <DisplayEm>Mac.</DisplayEm>
                  </>
                )}
              </Display>
              <Body style={styles.body}>
                {mode === 'fulldb'
                  ? 'Pulling the full Dunbar database over your Wi-Fi and reloading — this replaces the data on this device.'
                  : isSync
                    ? 'Pairing over Wi-Fi and combining both devices — nothing is deleted or duplicated.'
                    : 'Connecting to the helper on your Wi-Fi and reading your Messages export…'}
              </Body>
            </View>
          </>
        ) : phase.status === 'sync-done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Pair devices</Eyebrow>
            <Display style={styles.headline}>Paired</Display>
            <Body style={styles.body}>
              {`${phase.stats.peopleMerged} ${phase.stats.peopleMerged === 1 ? 'person' : 'people'} now on this device` +
                (phase.stats.peopleDeduped > 0 ? ` · ${phase.stats.peopleDeduped} matched and merged` : '') +
                (phase.stats.notesConcatenated > 0
                  ? ` · ${phase.stats.notesConcatenated} ${phase.stats.notesConcatenated === 1 ? 'note' : 'notes'} kept from both`
                  : '')}
              .{' '}
              {phase.converge === 'pending'
                ? 'Combining onto your other device…'
                : phase.converge === 'ok'
                  ? 'Your other device now holds the same combined data.'
                  : 'Open Pair devices on your other device to finish combining it there too.'}
            </Body>
            <Muted style={styles.body}>{circleSummary(phase.stats)}</Muted>
            {Platform.OS !== 'web' ? (
              <Muted style={styles.body}>
                This phone stays paired with your Mac — it updates itself whenever you open it. Unpair
                anytime in Settings.
              </Muted>
            ) : null}
          </View>
        ) : phase.status === 'done-fulldb' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Full database</Eyebrow>
            <Display style={styles.headline}>Database mirrored</Display>
            <Body style={styles.body}>
              This device now mirrors the full database — circles, notes, touchpoints, and settings.
            </Body>
          </View>
        ) : phase.status === 'done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Messaging and Social</Eyebrow>
            <Display style={styles.headline}>
              {resultMessage(phase.added, phase.updated)}
            </Display>
            <Body style={styles.body}>
              These signals fold into your circles — frequency and last-contacted only, never the
              message text.
            </Body>
          </View>
        ) : (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Couldn&apos;t import</Eyebrow>
            <Display style={styles.headline}>
              Something went <DisplayEm>wrong.</DisplayEm>
            </Display>
            <Body style={styles.body}>{phase.message}</Body>
          </View>
        )}
      </View>

      {phase.status === 'confirm-fulldb' ? (
        <View style={styles.actions}>
          <Button label="Replace all data on this phone" onPress={runFullDbMirror} />
          <Button label="Cancel" variant="ghost" onPress={done} />
        </View>
      ) : phase.status === 'sync-done' && phase.finishing ? (
        // Commit still in flight: the JS thread is (about to be) blocked by the heavy transaction, so
        // present a disabled "Finishing…" instead of a "Done" that would swallow the tap and feel dead.
        // It becomes a live "Done" the instant the commit completes.
        <Button label="Finishing…" disabled />
      ) : phase.status !== 'connecting' ? (
        <Button label="Done" onPress={done} />
      ) : null}
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      paddingVertical: Spacing.xxl,
    },
    resolveContent: {
      flexGrow: 1,
      paddingVertical: Spacing.xl,
    },
    top: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.xl,
    },
    actions: {
      gap: Spacing.sm,
    },
    copy: {
      alignItems: 'center',
      gap: Spacing.sm,
    },
    badge: {
      width: 76,
      height: 76,
      borderRadius: 38,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeMark: {
      color: c.white,
      fontSize: 38,
      lineHeight: 44,
    },
    headline: {
      textAlign: 'center',
      fontSize: 30,
      lineHeight: 36,
    },
    body: {
      textAlign: 'center',
      paddingHorizontal: Spacing.md,
    },
  });
