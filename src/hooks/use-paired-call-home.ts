import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, InteractionManager, Platform } from 'react-native';

import { getUserDataVersion } from '@/data/store';
import { noteSyncUnreachable, resetSyncUnreachable } from '@/hooks/use-sync-unreachable';
import { runPairedCallHome, type ReviewCoords } from '@/lib/paired-callhome';
import { noteDesktopSyncOutcome } from '@/lib/store-review';
import { markSyncSuccess, withinPostSyncGraceAndSettled } from '@/lib/sync-recency';

/**
 * MINIMUM interval between FOREGROUND-triggered syncs. The design is "sync on load and on foreground",
 * but with the desktop's digest server not yet live, every foreground still pulls the full ~23.9MB
 * snapshot and flashes "Syncing…" — so a quick blur/return (pulling the notification shade, an
 * app-switcher glance, a permission prompt: all of which fire iOS `inactive` → `active`) re-syncs
 * needlessly. Two minutes is long enough that those seconds-long cycles collapse to no sync, yet short
 * enough that returning after a real break still syncs promptly. It sits between the converge grace
 * window (60s) and the unreachable-notice cooldown (10m), matching the module's existing cadence scale.
 *
 * This gate applies ONLY to foreground re-entry — cold load always syncs, and manual sync (Settings →
 * `/sync-devices`) and the review surface (`import.tsx`) don't use this hook, so they always bypass it.
 */
export const FOREGROUND_SYNC_MIN_INTERVAL_MS = 2 * 60_000;

/**
 * Wire the phone's "call home on open" (mechanism B): whenever the app becomes active — the one
 * reliable iOS trigger — and a paired desktop is remembered, pull the desktop's snapshot and either
 * silently apply the union or route the user to the existing review surface. Mounted once at the app
 * root (see `app/_layout.tsx`).
 *
 * Native-only: the closed-loop converge needs the LAN server, and the whole feature is phone→desktop.
 * On web/desktop (the Electron shell) this hook is inert. Gated on `ready` so the router is mounted
 * before any navigation to `/import`.
 */
export function usePairedCallHome(ready: boolean): void {
  const router = useRouter();
  const appState = useRef(AppState.currentState);

  // Recency gate for FOREGROUND re-entry (see FOREGROUND_SYNC_MIN_INTERVAL_MS). `lastSyncAt` is the
  // completion time of the last pass that actually reached the desktop; `lastSyncVersion` is the
  // USER-DATA version captured at that moment (see {@link pendingLocalEdits}), so a later foreground can
  // tell whether there are unpushed local edits. Both are refs (not state): updating them must never
  // re-render or re-subscribe the listener.
  const lastSyncAt = useRef(0);
  const lastSyncVersion = useRef<number | null>(null);

  // Keep the LATEST router in a ref so the AppState listener can navigate to review without the effect
  // depending on `router`. `useRouter()` returns a NEW object reference on every navigation, so keeping
  // it in the dep array tore the effect down and re-ran `callHome()` on every route change — the phone
  // appeared to "constantly sync" during normal navigation. Syncing the ref in its own commit-time effect
  // (never during render) means navigation refreshes the ref but never re-subscribes the listener, so the
  // sync only fires on mount + real background → active transitions.
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  useEffect(() => {
    if (!ready || Platform.OS === 'web') return;

    const navigateToReview = (coords: ReviewCoords) => {
      // Read the latest router off the ref so review-mode navigation keeps working after route changes.
      routerRef.current.push({
        pathname: '/import',
        params: {
          host: String(coords.host),
          port: String(coords.port),
          token: String(coords.token),
          mode: 'syncdevices',
        },
      });
    };

    const callHome = () => {
      // Defer off the first paint so a foreground never blocks launch/UI; the orchestration guards
      // its own re-entry (the echo/loop flag), so overlapping foregrounds collapse to one pass.
      InteractionManager.runAfterInteractions(() => {
        // Wall-clock start of the pass, for the review prompt's slow-sync guard only (see
        // STORE_REVIEW_MAX_SYNC_PASS_MS). Deliberately inside `runAfterInteractions` so it times the
        // PASS and not the deferral we chose to pay.
        const passStartedAt = Date.now();
        void runPairedCallHome({
          navigateToReview,
          // Report an unreachable pass through the ACTIONABLE notice instead of the module's default
          // info pill. The pill was honest but a dead end — it named the failure and stopped there,
          // leaving "the Mac moved, so retry or pair again" as something the user had to be told out
          // of band. Handing the notice `callHome` is what lets its "Try again" re-run a real pass:
          // this hook owns `navigateToReview`, so a retry raised from anywhere still routes a review
          // prompt correctly. The notice keeps the pill's once-per-10-minutes throttle, so the app is
          // no noisier than before (see `use-sync-unreachable`).
          onUnreachable: () => noteSyncUnreachable(callHome),
        }).then((outcome) => {
          // A sync that SUCCEEDED, actually changed something, and didn't make the user wait is one of
          // the app's better moments to ask for a review. Self-gating and fire-and-forget: the trigger
          // rejects a failed pass, the routine no-op that runs on every foreground return, and a pass
          // whose wall-clock duration says the user sat through it; the policy handles the cooldown and
          // the cap (see `@/lib/store-review`).
          noteDesktopSyncOutcome(outcome, Date.now() - passStartedAt);
          // Arm the recency throttle after a pass that REACHED the Mac (settled/decided) OR found it
          // UNREACHABLE. Arming on unreachable is the complement to the module's dormant backoff: it
          // stops a normally-off Mac from re-running the pass on every foreground within the window,
          // where the old code left the refs untouched and re-paid the full ~38s reachability walk each
          // time. A `not-paired` / `already-running` pass did no real sync, so it stays "due".
          //
          // The pending-local-edits escape hatch is preserved by `lastSyncVersion`: `foregroundDueForSync`
          // still forces an attempt within the window when the user-data version has moved, so an
          // offline stretch can never swallow an upload — it only collapses idle re-entries.
          // `pushed-only` belongs here for the same reason `decided` does — it REACHED the Mac and settled
          // the pass. Omitting it would be a throttle leak with teeth: that outcome only happens while the
          // user-data version has moved, so `pendingLocalEdits` would keep forcing a pass on every single
          // foreground with nothing left to deliver.
          if (
            outcome.status === 'unchanged' ||
            outcome.status === 'pushed-only' ||
            outcome.status === 'decided' ||
            outcome.status === 'unreachable'
          ) {
            if (outcome.status !== 'unreachable') {
              // Reaching the Mac settles the problem the notice describes: take it down and clear its
              // cooldown so a LATER failure is reported promptly rather than throttled. An unreachable
              // pass must NOT reset it — that failure stands until a pass actually connects.
              resetSyncUnreachable();
              // Record a KNOWN-successful sync into the shared signal `import.tsx` and the notice also
              // read, so a probe that fails in a busy window right after this (e.g. a big post-pairing
              // converge) can't surface a false "couldn't reach your Mac". NEVER armed on 'unreachable'.
              markSyncSuccess(Date.now(), getUserDataVersion());
            }
            lastSyncAt.current = Date.now();
            // Captured AFTER the pass resolves, so it reflects the just-merged state — a later foreground
            // only reads "pending local edits" once the user actually writes something new. The pass's own
            // apply runs inside `runWhileApplyingSyncSnapshot`, which keeps the user-data counter still, so
            // this lands on the same value `pendingLocalEdits` will compare against.
            lastSyncVersion.current = getUserDataVersion();
          }
        });
      });
    };

    /**
     * Whether there is something a sync must CARRY to the Mac — the escape hatch that lets a foreground
     * re-entry beat the recency gate. Before the first successful pass there is no watermark to compare
     * against, so we always sync.
     *
     * Reads the USER-DATA counter, NOT the UI store version, and that distinction is the whole point.
     * The UI version is bumped by routine bookkeeping — this pass's own `updatePairedDesktopConnection`
     * stamp of `last_synced_at`, the persisted-digest write, the relay cursor/outbox churn, plus the
     * native change-listener echo of each of those rows — so it had ALREADY moved by the time the next
     * foreground read it. The gate therefore reported "pending local edits" on essentially every
     * re-entry, the two-minute throttle never held, and a quick app-switcher glance re-ran the full
     * pass: probe, ~20MB pull, merge, apply and a ~20MB push back. The user-data counter excludes those
     * bookkeeping tables (see `BOOKKEEPING_TABLES` in `data/store.ts`) and is held still by the sync's
     * own apply scope, so only a genuine local write moves it.
     *
     * This is the SAME signal — and the same reasoning — that `paired-callhome`'s digest short-circuit
     * already keys off, so the trigger and the orchestration now agree on what "pending" means instead
     * of the trigger firing passes the orchestration then short-circuits.
     */
    const pendingLocalEdits = () =>
      lastSyncVersion.current === null || getUserDataVersion() !== lastSyncVersion.current;

    // Whether a FOREGROUND re-entry is due for a sync. Two ways to qualify:
    //   1. Enough real time has passed since the last successful pass (the recency gate), OR
    //   2. There are unpushed local edits — the user-data version moved since that pass — which a sync
    //      must carry to the Mac even within the throttle window (never let the throttle swallow an
    //      upload). Before the first successful pass (`lastSyncVersion === null`) we always sync.
    const foregroundDueForSync = () => {
      // A KNOWN-successful sync happened very recently — e.g. a just-finished pairing/converge the Mac
      // may still be busy applying — so the Mac is provably present. Don't immediately re-probe it inside
      // the grace window (which would time out on the busy Mac and surface a false unreachable warning).
      // This reads the SAME shared signal `import.tsx` arms on a fresh pair, so a pairing done off this
      // hook still throttles the very next foreground. The check is skipped when there are unpushed local
      // edits since that success, so the grace can never swallow an upload.
      if (withinPostSyncGraceAndSettled(getUserDataVersion())) return false;

      const sinceLastSync = Date.now() - lastSyncAt.current;
      if (sinceLastSync >= FOREGROUND_SYNC_MIN_INTERVAL_MS) return true;
      return pendingLocalEdits();
    };

    // Run once on mount (the app is already active) — cold load ALWAYS syncs, the throttle governs
    // re-entry only — then on every background → active transition, subject to the recency gate.
    // Deps are `[ready]` only: navigation must NEVER re-subscribe this listener or re-fire a sync.
    callHome();
    const sub = AppState.addEventListener('change', (next) => {
      const cameToForeground = appState.current.match(/inactive|background/) && next === 'active';
      appState.current = next;
      if (cameToForeground && foregroundDueForSync()) callHome();
    });
    return () => sub.remove();
  }, [ready]);
}
