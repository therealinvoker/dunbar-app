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
  applyDeviceSync,
  computeDeviceSync,
  ingestFullDbFromLan,
  requestPeerConverge,
  startFullDbServer,
} from '@/lib/db-handoff';
import { parseHostsParam } from '@/lib/full-db-wire';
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
  // person" falls through to `sync-resolve`.
  | { status: 'sync-structure'; conflicts: CircleConflict[] }
  | { status: 'sync-resolve'; conflicts: CircleConflict[] }
  | { status: 'sync-done'; stats: MergeStats; converge: ConvergeStatus }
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
 * Deep-link target for `dunbar://import?host=…&port=…&token=…` (expo-router
 * auto-registers it as `/import`). Fetches the CSV the Mac helper is serving on
 * the LAN and imports it; all heavy lifting lives in `messages-handoff.ts`.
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
  // resolution can re-merge and apply WITHOUT re-fetching.
  const syncData = useRef<{ local: DbSnapshot; remote: DbSnapshot } | null>(null);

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

  /**
   * Close the loop after THIS device applied the union so the PEER also lands on it:
   *  - Desktop app view (web): the Electron main process drives convergence; we just ping the bridge
   *    it installed (`__dunbarSyncApplied`) to serve our union + trigger the phone's re-pull.
   *  - Phone (native scan): stand up our own LAN server (now serving the union) and call the desktop's
   *    `/sync-converge`, handing back our coords so it pulls us. Falls back to a guided manual step if
   *    the peer is unreachable or on an older build without the converge endpoint.
   */
  const closeLoop = (applied: MergeResult) => {
    // Record the sync in Settings ▸ Import history. HERE is the single choke point every one of the
    // four apply paths (no-conflict auto-apply, summary advance, whole-device structure choice,
    // per-person resolution) funnels through, and it runs only once the union has already been
    // committed — so success only, exactly one row per user-initiated sync, and never the peer's
    // converge leg (which applies the same union but never reaches this screen). Deltas are measured
    // against the PRE-merge local snapshot. Fire-and-forget and self-contained: `recordDeviceSync`
    // swallows its own rejections; the try/catch covers the synchronous half, so neither can disturb
    // a sync that has already succeeded and been committed.
    try {
      void recordDeviceSync(syncData.current?.local, applied.merged);
    } catch {
      // Logging is not the sync.
    }
    setPhase({ status: 'sync-done', stats: applied.stats, converge: 'pending' });
    const settle = (converge: ConvergeStatus) =>
      setPhase((p) => (p.status === 'sync-done' ? { ...p, converge } : p));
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
        // asynchronously afterwards. Keep serving for a grace window (well past this screen's lifecycle)
        // so that pull completes even if the user taps Done immediately; the desktop's fetch is a fast
        // LAN transfer, so this is generous. Then close the server so it doesn't linger on the LAN.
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
      } catch {
        stopScannerServer();
        settle('manual');
      }
    })();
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
        const { result, remote, local, resolved } = await computeDeviceSync({
          host: host ?? '',
          port: port ?? '',
          token: token ?? '',
          // Additional candidate LAN IPs the desktop offered (`hosts=ip1,ip2,…`); tried on the primary
          // host's network failure before mDNS. Absent on old-desktop QRs → [] (back-compat).
          hosts: parseHostsParam(hosts),
        });
        syncData.current = { local, remote };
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
          const applied = applyDeviceSync(local, remote);
          closeLoop(applied);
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
    if (conflicts.length > 0) {
      setPhase({ status: 'sync-structure', conflicts });
      return;
    }
    const data = syncData.current;
    if (!data) return;
    const applied = applyDeviceSync(data.local, data.remote);
    closeLoop(applied);
  };

  // Apply a whole-device circle grouping from the upfront decision: a GLOBAL resolution forces every
  // disagreement to the chosen side (a per-person pick would still beat it, but there are none here),
  // so the user never sees the per-person list. The union of circle DEFINITIONS is identical either
  // way; only assignments differ. Then close the convergence loop.
  const chooseStructure = (side: SyncSide) => {
    const data = syncData.current;
    if (!data) return;
    const applied = applyDeviceSync(data.local, data.remote, { [CIRCLE_RESOLUTION_ALL]: side });
    closeLoop(applied);
  };

  // Commit the union with the user's circle choices, then land on the summary.
  const resolveSyncConflicts = (resolution: CircleResolution) => {
    const data = syncData.current;
    if (!data) return;
    const applied = applyDeviceSync(data.local, data.remote, resolution);
    closeLoop(applied);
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
    const data = syncData.current;
    return (
      <Screen contentStyle={styles.resolveContent}>
        <CircleStructureChoice
          localCircles={data?.local.circles ?? []}
          remoteCircles={data?.remote.circles ?? []}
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
                {mode === 'fulldb' ? 'Full database' : isSync ? 'Sync devices' : 'Messaging and Social'}
              </Eyebrow>
              <Display style={styles.headline}>
                {mode === 'fulldb' ? (
                  <>
                    Mirroring your <DisplayEm>database.</DisplayEm>
                  </>
                ) : isSync ? (
                  <>
                    Combining your <DisplayEm>devices.</DisplayEm>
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
                    ? 'Pulling your other device over Wi-Fi and combining both — nothing is deleted or duplicated.'
                    : 'Connecting to the helper on your Wi-Fi and reading your Messages export…'}
              </Body>
            </View>
          </>
        ) : phase.status === 'sync-done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Sync devices</Eyebrow>
            <Display style={styles.headline}>
              {phase.converge === 'ok' ? 'Both devices combined' : 'Devices combined'}
            </Display>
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
                  : 'Open Sync devices on your other device to finish combining it there too.'}
            </Body>
            <Muted style={styles.body}>{circleSummary(phase.stats)}</Muted>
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
