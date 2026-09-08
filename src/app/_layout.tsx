import {
  Newsreader_500Medium,
  Newsreader_500Medium_Italic,
  Newsreader_600SemiBold,
  useFonts,
} from '@expo-google-fonts/newsreader';
import { DefaultTheme, Stack, ThemeProvider, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { AppState, InteractionManager, Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { DesktopCalendarConnectBridge } from '@/components/DesktopCalendarConnectBridge';
import { DesktopInfoAnswerBridge } from '@/components/DesktopInfoAnswerBridge';
import { DesktopInfoSuggestionsBridge } from '@/components/DesktopInfoSuggestionsBridge';
import { DesktopAnalyticsBridge } from '@/components/DesktopAnalyticsBridge';
import { DesktopNavBridge } from '@/components/DesktopNavBridge';
import { DesktopSyncBridge } from '@/components/DesktopSyncBridge';
import { DesktopWriteBridge } from '@/components/DesktopWriteBridge';
import { GlobalScrollbarStyle } from '@/components/GlobalScrollbarStyle';
import { GlobalSearchHost } from '@/components/GlobalSearch';
import { ImportBanner } from '@/components/ImportBanner';
import { NewPeopleToast } from '@/components/NewPeopleToast';
import { ResortPrompt } from '@/components/ResortPrompt';
import { ReviewPrompt } from '@/components/ReviewPrompt';
import { SuccessToast } from '@/components/SuccessToast';
import { SurfaceVisibilityHost } from '@/components/SurfaceVisibilityHost';
import { SyncStatusIndicatorHost } from '@/components/SyncStatusIndicatorHost';
import { SyncUnreachableNotice } from '@/components/SyncUnreachableNotice';
import { UndoToast } from '@/components/UndoToast';
import {
  ageOutNewPeople,
  ensureCirclesSorted,
  listPeople,
  reconcileImportedTouchpoints,
} from '@/data/repository';
import { initDatabaseSync } from '@/data/init';
import { noteAppForegrounded, runCoalescedAsync, whenChangeEventsSettle } from '@/data/store';
import { useIncomingContact } from '@/hooks/use-incoming-contact';
import { refreshLinkedContactName } from '@/hooks/use-linked-contact';
import { useNotificationRouting } from '@/hooks/use-notification-routing';
import { usePairedCallHome } from '@/hooks/use-paired-call-home';
import { useShareIntentRouting } from '@/hooks/use-share-intent-routing';
import { useColors, useIsDark } from '@/hooks/use-theme';
import { runAddressBackfill } from '@/lib/address-backfill';
import {
  flushScreenDwell,
  identifyAnalyticsUser,
  pauseScreenDwell,
  resumeScreenDwell,
  trackAppOpened,
  trackScreen,
} from '@/lib/analytics';
import { loadAnalyticsConsent } from '@/lib/analytics/consent';
import { runBirthdayBackfill } from '@/lib/birthday-backfill';
import { primeBirthdayNotifications } from '@/lib/birthday-notifications';
import { triggerGoogleCalendarSync } from '@/lib/calendar-google-sync';
import { resumeCalendarImport } from '@/lib/calendar-sync';
import { initDiagnostics, primeRedactionVocabulary } from '@/lib/diagnostics';
import { syncNewContacts } from '@/lib/contact-snapshot';
import { installLongTaskObserver } from '@/lib/perf';
import {
  drainPendingImessageCircleOps,
  writeImessageCircles,
  writeImessageContacts,
  writeImessageCustomStarters,
} from '@/lib/imessage-bridge';
import {
  pullInfoRequestAnswers,
  startInfoRequestAnswerPolling,
} from '@/lib/info-request-sync';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { pullSharedCircles, startSharedCirclePolling } from '@/lib/shared-circles/scheduler';
import { backfillContactThumbnails } from '@/lib/thumbnail-backfill';
// TEMPORARY (Circles undo diagnostic): a passive root touch counter feeding the
// shared buffer that is streamed to the laptop log server. Remove with the rest
// of the diagnostic.
import { UNDO_DEBUG, noteRootTouch, timeMaintenance } from '@/lib/undo-debug';
import { beginUserDataVersionSpan, traceUserDataVersion } from '@/lib/user-data-version-trace';
import {
  autoSyncContacts,
  backfillEphemeralContactPhotos,
  backfillRemoteContactPhotos,
} from '@/lib/scoring';

SplashScreen.preventAutoHideAsync();

// TEMPORARY (boot-thread-saturation diagnostic): install the >50ms long-task logger at module load —
// the earliest app code — so a cold boot captures every JS freeze during startup. No-op unless
// DUNBAR_DEBUG. Remove with the rest of the [perf] instrumentation.
installLongTaskObserver();

/**
 * Debounce window (ms) for the foreground maintenance cascade below. Because
 * `foregroundSync` fires on mount AND on every background→active `AppState`
 * transition, a user flicking away and straight back — or iOS's rapid
 * inactive→active churn — would otherwise re-run the ENTIRE battery
 * (`contactsChain`, `primeBirthdayNotifications`, `pullSharedCircles`,
 * `syncDailyNudgeFromSettings`, …) every single time. That battery dominates the
 * first ~7s of a session and produces the worst first-visit tab mounts, so
 * collapsing rapid re-entries into one run keeps the redundant work off the
 * interaction hot path. 60s is long enough to swallow quick app-switch bounces
 * yet short enough that a genuine return after a minute still refreshes; a
 * cold start always runs because the cursor starts at 0.
 */
const FOREGROUND_SYNC_DEBOUNCE_MS = 60_000;
// Epoch-ms of the last cascade run, module-scoped so it survives the effect
// re-subscribing; a foreground within FOREGROUND_SYNC_DEBOUNCE_MS is skipped.
let lastForegroundSyncAt = 0;

/**
 * How long after interactions settle to run the DEFERRED birthday-notification
 * prime. It is the single heaviest maintenance step (cancels + reschedules the
 * whole birthday window via many native calls — measured ~10.7s on a large book)
 * and is never needed in the first seconds, so it is pulled OFF the awaited
 * cold-start cascade and pushed clear of the first-interaction window (device logs
 * showed the first tab presses landing ~16s into launch). Paired with the
 * once-a-day self-throttle inside `primeBirthdayNotifications`, most launches skip
 * it entirely and a first-of-day launch pays it well after the initial navigation.
 */
const BIRTHDAY_PRIME_STARTUP_DELAY_MS = 15_000;

/**
 * Startup delay before the RELAY network pulls (`pullInfoRequestAnswers` +
 * `pullSharedCircles`) fire on a foreground. These two jobs fan out into a burst
 * of proxied HTTP GETs (friend-update answers, one per pending token; shared-circle
 * members/ops, one pair per joined circle). On DESKTOP those GETs are proxied
 * through the Electron main process, and at cold start the burst lands in main's
 * single IPC queue exactly as the user first clicks Inbox — so the Inbox's
 * cache-first `messages-recent-directions` invoke queues behind ~30 of them and
 * first paint is delayed seconds (measured). Pulling these two off the awaited
 * cold-start cascade and behind this delay lets the Inbox paint first; both pulls
 * are best-effort, self-throttled and in-flight-guarded (and the 60s interval
 * pollers below are the fallback), so a few seconds' deferral changes nothing
 * functionally. Kept comfortably past first paint but well under the 60s poll
 * interval so a freshly answered link still lands promptly.
 */
const RELAY_POLL_STARTUP_DELAY_MS = 4_000;

export default function RootLayout() {
  const [loaded] = useFonts({
    Newsreader_500Medium,
    Newsreader_500Medium_Italic,
    Newsreader_600SemiBold,
  });

  const [dbReady] = useState(() => {
    initDatabaseSync();
    return true;
  });

  const ready = loaded && dbReady;
  const colors = useColors();
  const isDark = useIsDark();
  // Active route (web) — used to scope the transparent nav theme to the drawer-only overlay ONLY (see
  // `navTheme` below). Kept above the early return so hooks run unconditionally.
  const pathname = usePathname();

  // Import a contact shared in from the iOS Contacts app ("Copy to Dunbar").
  useIncomingContact();

  // Route notification taps: a reach-out nudge opens Today (the app otherwise
  // opens to Circles). Gated on `ready` so the router is mounted first.
  useNotificationRouting(ready);

  // Route content shared into Dunbar from the iOS share sheet to the /share
  // circle picker (handles both cold-launch and warm shares). Gated on `ready`
  // so the router is mounted first.
  useShareIntentRouting(ready);

  // "Paired devices" call-home: when the app becomes active and a desktop is
  // paired, pull its snapshot over the LAN and either silently apply the union
  // or route to the existing review surface. Native-only; inert on web/desktop.
  usePairedCallHome(ready);

  useEffect(() => {
    if (ready) SplashScreen.hideAsync();
  }, [ready]);

  // Crash/error diagnostics. Installed on launch, once, and ONLY after the
  // database is open — the consent gate (Settings ▸ Privacy ▸ Diagnostics, on by
  // default) is a `settings` row, and an opted-out user must install no handlers
  // at all. Fully inert until a `SENTRY_DSN` is configured, so this is a no-op on
  // every build shipped before that happens (see lib/diagnostics/config.ts).
  //
  // The vocabulary prime is separate and deliberately second: it hands the
  // scrubber the person names in THIS database so it can delete them from
  // outgoing strings by exact match rather than by heuristic. Those names are
  // only ever used to recognize themselves — see lib/diagnostics/scrub.ts.
  useEffect(() => {
    if (!ready) return;
    void initDiagnostics().then((active) => {
      if (!active) return;
      void primeRedactionVocabulary(async () =>
        (await listPeople()).map((p) => p.name).filter((n): n is string => typeof n === 'string'),
      );
    });
    // Product analytics consent (Settings ▸ Privacy ▸ Analytics, opt-out/on by
    // default) shares this startup slot with diagnostics. `loadAnalyticsConsent`
    // does two things and the ORDER IS THE PRIVACY GUARANTEE: it primes the
    // synchronous consent mirror from the synced `settings` row, and only on the
    // consented path does it build the PostHog client at all. Nothing can capture
    // before this resolves, because until it does there is no client to capture
    // with — see `lib/analytics/posthog-sdk.ts` for why an SDK that captures in
    // its own constructor cannot be made safe by opting out after the fact.
    //
    // Everything downstream stays inside the consented branch: the identify call
    // (which itself emits an event) and the cold-start `app_opened`. Never throws
    // — the gate fails open on a read error, and capture is best-effort.
    void loadAnalyticsConsent().then(async (analyticsEnabled) => {
      if (!analyticsEnabled) return;
      await identifyAnalyticsUser();
      trackAppOpened(true);
    });
  }, [ready]);

  // Screen-view tracking: fire a `screen_view` (route TEMPLATE only — see
  // `trackScreen`, which strips ids/tokens) whenever the active route changes,
  // once the router is mounted. Keyed on `pathname` so React re-runs it only on a
  // real navigation; the initial ready→true pass records the first screen.
  useEffect(() => {
    if (!ready || !pathname) return;
    trackScreen(pathname);
  }, [ready, pathname]);

  // Screen-DWELL policy: `trackScreen` already TIMES each tab (emitting `screen_time` on the next
  // navigation — see `@/lib/analytics`). This effect decides WHEN that clock should stop, so the
  // per-tab time split reflects attention rather than a window left open:
  //   • backgrounded / minimized — `AppState` (web maps this to `visibilitychange`), all platforms;
  //   • 60s with no interaction — web/desktop idle watcher (native relies on `AppState` instead);
  //   • the desktop shell fronting the Assistant CHROME view over the (occluded) app webview — the
  //     shell pauses us via `window.__dunbarSetDwellActive(false)` and times the Assistant itself, so
  //     the tab underneath doesn't keep counting (the counterpart to `DesktopAnalyticsBridge`).
  // A best-effort `pagehide` flush emits the final segment when the desktop window goes away.
  useEffect(() => {
    if (!ready) return;

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') resumeScreenDwell();
      else pauseScreenDwell();
    });

    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return () => appStateSub.remove();
    }

    // Idle watcher (web/desktop): pause after IDLE_MS of no interaction; the next interaction resumes.
    const IDLE_MS = 60_000;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let idle = false;
    const onActivity = () => {
      if (idle) {
        idle = false;
        resumeScreenDwell();
      }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idle = true;
        pauseScreenDwell();
      }, IDLE_MS);
    };
    const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll'] as const;
    for (const evt of activityEvents) window.addEventListener(evt, onActivity, { passive: true });
    onActivity(); // arm the idle timer immediately

    // Shell → app pause signal (desktop only): the Assistant chrome view covers the app webview.
    const w = window as unknown as { __dunbarSetDwellActive?: (active: boolean) => void };
    w.__dunbarSetDwellActive = (active) => {
      if (active) resumeScreenDwell();
      else pauseScreenDwell();
    };

    const onPageHide = () => flushScreenDwell();
    window.addEventListener('pagehide', onPageHide);

    return () => {
      appStateSub.remove();
      for (const evt of activityEvents) window.removeEventListener(evt, onActivity);
      if (idleTimer) clearTimeout(idleTimer);
      window.removeEventListener('pagehide', onPageHide);
      delete w.__dunbarSetDwellActive;
    };
  }, [ready]);

  // Resume an interrupted calendar import on launch (e.g. the app was closed
  // mid-scan). No-ops unless access was granted and history is still pending.
  useEffect(() => {
    if (ready) resumeCalendarImport();
  }, [ready]);

  // Pull connected Google accounts on launch so new events / second-account
  // events are reasonably fresh before the first Where visit. Throttled +
  // fire-and-forget; no-ops when no Google account is connected or offline.
  useEffect(() => {
    if (ready) triggerGoogleCalendarSync();
  }, [ready]);

  // Silently look for newly-added contacts on launch and whenever the app comes
  // back to the foreground. Deferred off the first paint via InteractionManager
  // so it never blocks launch/UI. The snapshot diff (`syncNewContacts`) runs
  // FIRST and files brand-new contacts into the intake ("New") circle; only then
  // does the once-a-day full re-sync (`autoSyncContacts`, self-throttled) run, so
  // it can't claim a new contact into Network before the diff routes it to New.
  // One-shot photo backfills heal stale cache-path avatars (when daily sync is
  // throttled) and localize any remote `http(s)://` avatars to on-disk files so
  // they never stall a network image load. The daily reach-out nudge is also
  // re-scheduled so its name-dropped
  // title reflects who is due today (the due-today set drifts day to day).
  const appState = useRef(AppState.currentState);
  useEffect(() => {
    if (!ready) return;
    // Pending handle for the deferred birthday prime, cleared on unmount so a late
    // fire can't run against a torn-down tree.
    let birthdayPrimeTimer: ReturnType<typeof setTimeout> | undefined;
    // Deferred relay network pulls (see RELAY_POLL_STARTUP_DELAY_MS) — tracked so the
    // effect cleanup cancels a pending run and overlapping foregrounds never stack.
    let relayPollTimer: ReturnType<typeof setTimeout> | undefined;
    const foregroundSync = () => {
      // Skip a redundant re-run if the whole battery ran within the debounce
      // window (see FOREGROUND_SYNC_DEBOUNCE_MS). Stamp BEFORE deferring so a
      // second foreground that lands while this run is still queued behind
      // interactions doesn't enqueue a second cascade. A cold start (cursor 0)
      // and a genuine return after the window both fall through and run.
      const now = Date.now();
      if (now - lastForegroundSyncAt < FOREGROUND_SYNC_DEBOUNCE_MS) return;
      lastForegroundSyncAt = now;
      InteractionManager.runAfterInteractions(() => {
        // Every job below is wrapped in `traceUserDataVersion`, which under `DUNBAR_DEBUG` reports how
        // much that job advanced the USER-DATA version — the counter the paired call-home reads to decide
        // whether it may offer its cheap `/sync-digest.json` probe instead of re-pulling the whole ~23.9MB
        // snapshot. This battery runs on the SAME background→active transition as the call-home, so a job
        // that writes on a foreground where the user changed nothing withholds the probe on every single
        // foreground, and the only symptom is that sync stays expensive. With the flag OFF the wrapper
        // returns the job's promise untouched, so these stay the same fire-and-forget calls in the same
        // order they always were; with it ON it awaits each one so the delta it prints is that job's own.
        const endSpan = beginUserDataVersionSpan('foregroundSync');
        // TEMPORARY (cold-start diagnostic): each job below is additionally wrapped
        // in `timeMaintenance`, which logs `PERF maintenance <job> <ms>ms` to the
        // laptop forwarder when that job settles — sizing the DB-maintenance battery
        // (a cold-start suspect) on-device. It's a no-op passthrough when the flag
        // is off and never changes ordering, concurrency, or error handling.
        //
        // COALESCE PEOPLE RECOMPUTES (cold-start): every people-writing job below
        // (age-out, circle sort, contact sync, the fire-and-forget birthday /
        // address / photo backfills) bumps the version, so each used to fire its OWN
        // full `computePeople` scan (~600ms) — N jobs → N scans on the JS thread
        // right as the first taps land. `runCoalescedAsync` HOLDS every recompute —
        // explicit bumps AND iOS's tick-late native change events — for the whole
        // async span and flushes EXACTLY ONE at the end (in a `finally`, so the
        // terminal recompute fires even if a job throws — the final state is always
        // visible). The trailing `whenChangeEventsSettle()` keeps the scope open
        // until the write burst goes quiet, so the fire-and-forget backfills' first
        // passes collapse into that single recompute too; the thumbnail backfill's
        // deliberately 20s-spaced later passes settle out and refresh on their own.
        void runCoalescedAsync(async () => {
          // Drain the intake ("New") circle of anyone left un-triaged for >7 days
          // into Network. Pure DB maintenance (no contacts permission needed),
          // idempotent, and best-effort — runs independently of the contacts sync.
          await traceUserDataVersion('ageOutNewPeople', () =>
            timeMaintenance('ageOutNewPeople', () => ageOutNewPeople()),
          );
          // One-time rescue: if the rank/quota circle sort has never run on this
          // install but people exist, run it once so nobody is stranded unsorted in
          // the "Never"-cadence Network circle (which empties the Today feed). Gated
          // by a persisted flag, so it never re-shuffles circles on later launches.
          await traceUserDataVersion('ensureCirclesSorted', () =>
            timeMaintenance('ensureCirclesSorted', () => ensureCirclesSorted()),
          );
          // The contacts chain stays ONE step: the group below is gated on `syncNewContacts` SETTLING
          // (not merely starting), so it must keep its `.finally` rather than become sibling steps.
          await traceUserDataVersion('contactsChain', () =>
            timeMaintenance('contactsChain', () =>
              syncNewContacts().finally(() => {
                void traceUserDataVersion('autoSyncContacts', () =>
                  timeMaintenance('autoSyncContacts', () => autoSyncContacts()),
                );
                void traceUserDataVersion('backfillEphemeralContactPhotos', () =>
                  timeMaintenance('backfillEphemeralContactPhotos', () => backfillEphemeralContactPhotos()),
                );
                void traceUserDataVersion('backfillRemoteContactPhotos', () =>
                  timeMaintenance('backfillRemoteContactPhotos', () => backfillRemoteContactPhotos()),
                );
                // One-time birthday backfill for existing contacts (permission-gated,
                // idempotent); it (re)schedules birthday reminders when it populates.
                void traceUserDataVersion('runBirthdayBackfill', () =>
                  timeMaintenance('runBirthdayBackfill', () => runBirthdayBackfill()),
                );
                // One-time mailing-address backfill for existing contacts
                // (permission-gated, idempotent, empty-only so it never clobbers).
                void traceUserDataVersion('runAddressBackfill', () =>
                  timeMaintenance('runAddressBackfill', () => runAddressBackfill()),
                );
                // Fill in inline photo thumbnails for contacts imported before the
                // column existed, so their photos survive a device sync. Chunked,
                // budgeted and resumable — see `thumbnail-backfill`. Runs after the
                // photo-localizing passes above so freshly downloaded avatars are on
                // disk and become candidates in the same session.
                void traceUserDataVersion('backfillContactThumbnails', () =>
                  timeMaintenance('backfillContactThumbnails', () => backfillContactThumbnails()),
                );
              }),
            ),
          );
          await traceUserDataVersion('syncDailyNudgeFromSettings', () =>
            timeMaintenance('syncDailyNudgeFromSettings', () => syncDailyNudgeFromSettings()),
          );
          // NOTE: `pullInfoRequestAnswers` + `pullSharedCircles` used to run HERE,
          // inside the awaited cascade. They fan out into a burst of proxied HTTP
          // GETs that, on desktop, congest the Electron main IPC queue right as the
          // user first clicks Inbox — so the Inbox's cache-first invoke queued behind
          // them and first paint stalled seconds. They are now DEFERRED past first
          // paint (see relayPollTimer / RELAY_POLL_STARTUP_DELAY_MS below), which is
          // safe: both are best-effort, self-throttled + in-flight-guarded, and the
          // 60s interval pollers are the fallback. Their store writes now land after
          // the cascade's terminal recompute and trigger their own refresh — which is
          // correct, since applying freshly pulled remote data should re-render.
          // Refresh the iMessage extension's App Group snapshots (contacts +
          // circles) and drain any "Add to circle" choices the sender queued from
          // inside Messages, applying them match-or-create. Best-effort + native-
          // only (no-op on web); each fn swallows its own errors.
          await traceUserDataVersion('writeImessageContacts', () =>
            timeMaintenance('writeImessageContacts', () => writeImessageContacts()),
          );
          await traceUserDataVersion('writeImessageCircles', () =>
            timeMaintenance('writeImessageCircles', () => writeImessageCircles()),
          );
          // Refresh the user's own "Custom" starters snapshot too, so starters
          // added on another paired device (synced into the settings table) reach
          // the extension on the next foreground even without an in-app edit.
          await traceUserDataVersion('writeImessageCustomStarters', () =>
            timeMaintenance('writeImessageCustomStarters', () => writeImessageCustomStarters()),
          );
          await traceUserDataVersion('drainPendingImessageCircleOps', () =>
            timeMaintenance('drainPendingImessageCircleOps', () => drainPendingImessageCircleOps()),
          );
          // NOTE: `primeBirthdayNotifications` used to run HERE, inside the awaited
          // cascade. It is the heaviest step (~10.7s on a large book) and isn't
          // needed at cold start, so it is now scheduled separately + deferred well
          // past first interaction (see the birthdayPrimeTimer below) and
          // self-throttled to once/day, keeping it off the startup hot path.
          // If the user linked their own contact card, re-read it by id and sync
          // the display name when it changed. Best-effort + no-ops when nothing is
          // linked; guards a deleted contact without clearing the saved name.
          await traceUserDataVersion('refreshLinkedContactName', () =>
            timeMaintenance('refreshLinkedContactName', () => refreshLinkedContactName()),
          );
          // Re-run the import-touchpoint reconcile HERE, at the tail of the cascade, as well as in
          // `initDatabaseSync`. Init's copy runs BEFORE everything that can move an import-anchored
          // person's `lastContactAt` — a device-sync merge (`mergeContactAnchor`), a re-import, a
          // contacts re-sync — so a move landing after it stayed unreconciled until the NEXT cold
          // start, and the redate then crossed on its own push. That is two full-database pushes for
          // one logical change: one captured push moved 20.6MB in 8s to deliver exactly two
          // `occurred_at` redates, both onto values `lastContactAt` had already taken in the previous
          // push. Running the pass again after this foreground's writers lets the redate ride the push
          // that the move itself already earned.
          //
          // This REORDERS when the write happens; it never withholds one. Nothing is skipped or
          // deferred — the same rows are written, one pass earlier — so it carries no risk of a change
          // failing to reach the Mac.
          //
          // Safe to run every foreground because the pass is idempotent and QUIET WHEN CLEAN: it
          // returns 0 without calling `bumpVersion()` when nothing needs repair, so a converged
          // database does not dirty the change counter and cannot withhold the digest probe (the
          // property `paired-callhome.clean-foreground-gate.test.ts` pins). Placed BEFORE the settle
          // below so its own change events are absorbed into the cascade's single terminal recompute.
          await traceUserDataVersion('reconcileImportedTouchpoints', () =>
            timeMaintenance('reconcileImportedTouchpoints', () => reconcileImportedTouchpoints()),
          );
          // Absorb the TAIL of the write burst inside the coalescing scope: the
          // fire-and-forget backfills launched above (and iOS's tick-late native
          // change events) are still landing, so wait for the change-event stream to
          // go quiet before the scope closes and flushes its single recompute.
          await whenChangeEventsSettle();
          endSpan();
        }).catch(() => {
          // Best-effort maintenance: every job above already swallows its own errors, and under the
          // trace flag `traceUserDataVersion` re-throws after logging the delta, so keep that from
          // surfacing as an unhandled rejection in a diagnostic build. `runCoalescedAsync` still flushes
          // its one terminal recompute from its `finally` before the rejection reaches here.
        });

        // Birthday priming (DEFERRED): pulled out of the awaited cascade above —
        // it is the heaviest step and isn't needed at cold start. Fire it well past
        // the first-interaction window; it self-throttles to once/day, so a rapid
        // re-foreground (or a repeat launch within the day) is a cheap no-op. Tracked
        // so the effect cleanup cancels a pending run; a previous pending timer is
        // cleared first so overlapping foregrounds never stack duplicate primes.
        if (birthdayPrimeTimer) clearTimeout(birthdayPrimeTimer);
        birthdayPrimeTimer = setTimeout(() => {
          void traceUserDataVersion('primeBirthdayNotifications', () =>
            timeMaintenance('primeBirthdayNotifications', () => primeBirthdayNotifications()),
          );
        }, BIRTHDAY_PRIME_STARTUP_DELAY_MS);

        // Relay network pulls (DEFERRED off cold start): moved out of the awaited
        // cascade above so their proxied-GET burst doesn't congest the desktop main
        // IPC queue during the Inbox's first paint (see RELAY_POLL_STARTUP_DELAY_MS).
        // Idle-deferred on fire like the interval pollers, and a pending run is
        // cleared first so overlapping foregrounds never stack duplicates.
        //
        // COALESCED (relay-storm fix): these two pulls fan out into ~30 network-paced
        // people/circle writes. Before they were deferred out of the cascade above they
        // rode ITS `runCoalescedAsync`; pulling them onto this bare timer dropped that, so
        // each response bumped the store on its own — and because the responses land
        // >140ms apart, `emitSoon`'s trailing debounce can't bridge them, firing a train of
        // ~30 full people recomputes + list re-renders that janked the app for ~15s after
        // every cold boot (measured as a run of 500–2000ms long tasks). Holding both pulls
        // in one `runCoalescedAsync` (exactly as the cascade does) flushes EXACTLY ONE bump
        // when the burst settles. This window is a background-sync tail (4s+ after boot, past
        // first paint) where briefly held reactivity is fine — and the app is SMOOTHER for it:
        // no mid-storm stutter, and freshly pulled data lands in a single repaint. Kept
        // concurrent via `Promise.all` so the batch is no longer than the slower pull; the
        // trailing `whenChangeEventsSettle()` absorbs the tick-late native change events into
        // this scope so they can't fire extra recomputes after release.
        if (relayPollTimer) clearTimeout(relayPollTimer);
        relayPollTimer = setTimeout(() => {
          InteractionManager.runAfterInteractions(() => {
            void runCoalescedAsync(async () => {
              await Promise.all([
                traceUserDataVersion('pullInfoRequestAnswers', () =>
                  timeMaintenance('pullInfoRequestAnswers', () => pullInfoRequestAnswers()),
                ),
                traceUserDataVersion('pullSharedCircles', () =>
                  timeMaintenance('pullSharedCircles', () => pullSharedCircles()),
                ),
              ]);
              await whenChangeEventsSettle();
            });
          });
        }, RELAY_POLL_STARTUP_DELAY_MS);
      });
    };
    foregroundSync();
    const sub = AppState.addEventListener('change', (next) => {
      const came = appState.current.match(/inactive|background/) && next === 'active';
      appState.current = next;
      if (came) {
        // Collapse the resume THUNDERING HERD — every frozen interval firing at once, this battery, the
        // call-home heartbeat, the relay polls — into ONE store bump instead of one per writer, so the
        // mounted tree reconciles a single time. Opened before the battery starts so its own writes land
        // inside the window. See `RESUME_COALESCE_MS`.
        noteAppForegrounded();
        foregroundSync();
        // A background→active return is a warm open (cold_start:false); the
        // cold-start open fires once from the consent-prime effect above.
        trackAppOpened(false);
      }
    });
    // Re-poll friend-update answers WHILE the app stays open. `foregroundSync`
    // only fires on mount + background→active, so an answer that arrives while the
    // user watches an already-foreground app (send a test link, then wait for it)
    // was never fetched. This self-throttled tick closes that gap; see
    // `startInfoRequestAnswerPolling`.
    //
    // IDLE-DEFER (bottom-nav responsiveness): each tick's pull mutates the store,
    // which forces a `computePeople` full scan — running that synchronously while
    // the user is tapping queues taps behind it. We keep the SAME cadence (the
    // interval still fires on time) but push each tick's store-mutating work behind
    // `InteractionManager.runAfterInteractions`, so it yields until the active
    // interaction settles instead of contending with it. Both pulls are already
    // self-throttled + in-flight-guarded, so a deferred tick that overlaps the next
    // one is a cheap no-op and functional behavior is unchanged.
    const stopInfoRequestPolling = startInfoRequestAnswerPolling(
      undefined,
      () =>
        new Promise<void>((resolve) => {
          InteractionManager.runAfterInteractions(() => {
            void pullInfoRequestAnswers().finally(() => resolve());
          });
        }),
    );
    // Same gap, same fix, for the SHARED (pooled) circles relay pull: without
    // this tick a peer's contribution only landed on a relaunch or when the
    // shared-circle drawer was opened, so on desktop — open for hours, never
    // firing background→active — the pooled cards on the board never grew. Its
    // periodic work is idle-deferred the same way (see above).
    const stopSharedCirclePolling = startSharedCirclePolling(
      undefined,
      () =>
        new Promise<number>((resolve) => {
          InteractionManager.runAfterInteractions(() => {
            void pullSharedCircles()
              .then((applied) => resolve(applied))
              .catch(() => resolve(0));
          });
        }),
    );
    return () => {
      sub.remove();
      stopInfoRequestPolling();
      stopSharedCirclePolling();
      if (birthdayPrimeTimer) clearTimeout(birthdayPrimeTimer);
      if (relayPollTimer) clearTimeout(relayPollTimer);
    };
  }, [ready]);

  if (!ready) return null;

  // Desktop web overlay routes: on web these routes render their content inside a
  // web-only overlay primitive — a right-hand `<SidePanel>` (person, drifting,
  // manage-circles, notification-birthdays, profile, request-info, message
  // composers, …) or a centered `<Dialog fullHeight>` (new-contact, new-circle,
  // friend-update) under a `Platform.OS==='web'` branch. We present the route as a transparent,
  // non-animated overlay so the primitive's own scrim keeps the view behind it
  // visible. Native keeps the bottom-sheet `slide_from_bottom` modal exactly as
  // before.
  const isWeb = Platform.OS === 'web';
  const panelScreenOptions = {
    presentation: (isWeb ? 'transparentModal' : 'modal') as 'transparentModal' | 'modal',
    animation: (isWeb ? 'none' : 'slide_from_bottom') as 'none' | 'slide_from_bottom',
    ...(isWeb ? { contentStyle: { backgroundColor: 'transparent' } } : null),
  };
  // Desktop-only DRAWER-ONLY overlay routes (`person-overlay/[id]` and
  // `request-info-overlay`): unlike the panel routes above they must NOT keep the
  // tab painted behind them — the Electron shell fronts the transparent webview
  // over the Assistant chrome, so anything the app paints behind the drawer would
  // hide the Assistant. A plain `card` (not `transparentModal`) lets the navigator
  // hide the tab beneath it; the transparent contentStyle + the route's transparent-
  // page effect + the transparent nav theme background (see `navTheme` below — the
  // card container itself paints the nav theme's `colors.background`, NOT
  // `contentStyle`) leave only the drawer + scrim painting, so the Assistant chrome
  // shows through. Native never navigates here; keep the modal presentation there
  // for parity.
  const overlayScreenOptions = {
    presentation: (isWeb ? 'card' : 'modal') as 'card' | 'modal',
    animation: (isWeb ? 'none' : 'slide_from_bottom') as 'none' | 'slide_from_bottom',
    ...(isWeb ? { contentStyle: { backgroundColor: 'transparent' } } : null),
  };
  // On web the navigator's card container paints the React Navigation theme
  // background, which sits OPAQUELY behind the drawer-only overlay's scrim and
  // would hide the Assistant chrome — so for the overlay route we make it
  // transparent, letting the Assistant show through the transparent webview.
  //
  // CRITICAL — scope the transparency to the OVERLAY presentations ONLY. A GLOBAL
  // transparent theme background flickered every OTHER web navigation (Assistant→tab,
  // tab→tab): React Navigation briefly paints the theme background between scenes
  // during a transition, and a transparent one let the embedded <webview> composite
  // through to the desktop chrome for a frame. So we keep the theme background OPAQUE
  // (the app's own `colors.bg`, matching the Stack `contentStyle`) for normal routes
  // and flip it transparent only while a drawer-only OVERLAY route is active: the
  // friend `person-overlay` OR the `request-info-overlay` (the desktop Assistant
  // Request presentation). Both are distinct from their OPAQUE in-app twins
  // (`/person/[id]`, `/request-info`), so plain in-app `/request-info` stays opaque
  // with its tab behind it — the substring `/request-info-overlay` never matches the
  // shorter `/request-info`. The `ThemeProvider` stays mounted on web either way
  // (only its value changes) so the Stack never remounts and navigation/webview state
  // is preserved. Native keeps the default theme untouched to avoid transition flashes.
  const isOverlayRoute =
    isWeb &&
    typeof pathname === 'string' &&
    (pathname.includes('/person-overlay') || pathname.includes('/request-info-overlay'));
  const navTheme = {
    ...DefaultTheme,
    colors: { ...DefaultTheme.colors, background: isOverlayRoute ? 'transparent' : colors.bg },
  };

  const stack = (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
      }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="onboarding" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="person/[id]" options={panelScreenOptions} />
      <Stack.Screen name="person-overlay/[id]" options={overlayScreenOptions} />
      <Stack.Screen name="new-friends" options={panelScreenOptions} />
      <Stack.Screen name="search" options={panelScreenOptions} />
      <Stack.Screen name="drifting" options={panelScreenOptions} />
      <Stack.Screen name="duplicates" options={panelScreenOptions} />
      <Stack.Screen name="recently-removed" options={panelScreenOptions} />
      <Stack.Screen name="new-contact" options={panelScreenOptions} />
      <Stack.Screen name="new-circle" options={panelScreenOptions} />
      <Stack.Screen name="manage-circles" options={panelScreenOptions} />
      <Stack.Screen
        name="notifications"
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="notification-birthdays" options={panelScreenOptions} />
      <Stack.Screen
        name="share"
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="message-circle" options={panelScreenOptions} />
      <Stack.Screen name="message-person" options={panelScreenOptions} />
      <Stack.Screen name="request-info" options={panelScreenOptions} />
      <Stack.Screen name="request-info-overlay" options={overlayScreenOptions} />
      <Stack.Screen name="profile" options={panelScreenOptions} />
      <Stack.Screen name="friend-update/[token]" options={panelScreenOptions} />
      <Stack.Screen name="circle-invite/[token]" options={panelScreenOptions} />
      <Stack.Screen name="share-circle" options={panelScreenOptions} />
      <Stack.Screen name="shared-circle/[id]" options={panelScreenOptions} />
    </Stack>
  );

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* TEMPORARY (Circles undo diagnostic): a PASSIVE root touch counter. This
          outer View uses a bare `onTouchStart` — the SAME passive-listener pattern
          the Circles reveal band / confirm strip already use. It never sets
          `onStartShouldSetResponder`, so it does NOT participate in responder
          negotiation and can NOT capture, consume, or alter touch delivery to
          anything below. It just bumps `rootTouches`, proving whether ANY touch
          reaches the React tree during the undo attempts (rules out a frozen JS
          thread / OS-level touch loss / a full-screen overlay). */}
      <View style={{ flex: 1 }} onTouchStart={UNDO_DEBUG ? noteRootTouch : undefined}>
      <SafeAreaProvider>
        {/* NO <PostHogProvider> HERE, DELIBERATELY. Its only jobs are touch and
            screen autocapture, and we want neither: screen views are recorded by
            hand in `trackScreen()` as route TEMPLATES, and touch autocapture reads
            `accessibilityLabel` off every tapped ancestor — which on this app means
            contact names and email addresses ("Edit email jane@example.com",
            "Remove Jane Smith from Dunbar"), with no scrubbing. That would
            contradict the Settings copy ("Never your messages, contacts, notes or
            names") and section 9 of the public privacy page.

            Not mounting the provider is stronger than mounting it with
            `captureTouches: false`: the touch handler lives inside the provider, so
            with no provider there is no flag left to flip back on. Do not add it. */}
        <StatusBar style={isDark ? 'light' : 'dark'} />
        {/* App-wide themed scrollbar (web only, no-op on native). Token-driven so
            it follows the light/dark theme at runtime — the durable global baseline
            behind the per-component scrollbar styles. */}
        <GlobalScrollbarStyle />
        {isWeb ? <ThemeProvider value={navTheme}>{stack}</ThemeProvider> : stack}
        {/* Shared top-right people search, mounted ONCE for the whole app (was
            previously a sibling of `<Tabs>` inside `(tabs)/_layout`). It gates its
            own visibility on the globally-focused tab (visible on every tab except
            Where; hidden on modals/overlays and non-tab routes), which is robust to
            desktop `router.navigate` between tabs while a `/person/[id]` modal is
            open — the case where the old per-`(tabs)`-instance gating left the
            destination tab with no search. Rendered as a navigator sibling (like the
            bridges) so it floats above each tab without touching all five screens. */}
        <GlobalSearchHost />
        {/* Publishes the globally-focused tab to `lib/surface-visibility` so the reactive data layer can
            skip recomputing loaders for surfaces nobody is looking at. Renders nothing; mounted beside
            the search host because both need the same focused-leaf signal. */}
        <SurfaceVisibilityHost />
        {/* Desktop-only: bridges the Electron shell's left-nav taps + deep links
            to expo-router and publishes the active route for tab highlighting;
            DesktopSyncBridge exposes the Connect & Sync / CSV-import hooks the
            shell drives. Both no-op on native. Mounted here so they are live on
            every route. */}
        <DesktopNavBridge />
        <DesktopSyncBridge />
        <DesktopWriteBridge />
        {/* Desktop-only: exposes window.__dunbarCaptureEvent so the Electron shell can forward its
            pairing-funnel milestones into the app's consent-gated PostHog pipeline (they inherit
            is_desktop). No-op on native. */}
        <DesktopAnalyticsBridge />
        <DesktopInfoAnswerBridge />
        {/* Desktop-only: exposes window.__dunbarConnectGoogleCalendar so the shell's batch-import panel
            "Connect Google Calendar" button can run the EXISTING importGoogleCalendar path in the app
            view after the main-process OAuth mints tokens. No-op on native. */}
        <DesktopCalendarConnectBridge />
        {/* FM "suggested updates" transport: stashes desktop-swept proposals into the
            `use-info-suggestions` store so the friend card's "Suggested updates" section can
            review/apply them per field. The persistent review TOAST + the pending LIST now live in the
            desktop Electron chrome (Assistant tab), so the app no longer renders either — it keeps only
            this bridge (transport) and the friend-card review surface. */}
        <DesktopInfoSuggestionsBridge />
        <ImportBanner />
        <NewPeopleToast />
        {/* Non-blocking "Syncing…" chip shown while a paired device sync runs, so a
            momentarily heavy UI reads as "syncing" rather than an ignored tap. Hosted
            so it only paints while a bottom TAB is focused — never over a modal/overlay
            drawer (the friend-update responder, /person/[id], …) whose title it would
            otherwise cover. See SyncStatusIndicatorHost for why route-gating (not
            zIndex) is the correct fix for a root-mounted, native-only overlay. */}
        <SyncStatusIndicatorHost />
        {/* The actionable counterpart: when a paired sync can't reach the Mac, this offers the two
            ways out (retry, or pair again) instead of leaving the user with a notice and no next step. */}
        <SyncUnreachableNotice />
        <SuccessToast />
        <UndoToast />
        {/* Web re-sort confirmation ("Re-sort your circles?"). Root-mounted so an
            import completing on any route surfaces the app's Yes/No dialog. */}
        <ResortPrompt />
        {/* The App Store review ask. Root-mounted because one of its three triggers fires from the
            Assistant answer-poll, which isn't a component and has no screen of its own to host a
            dialog. Inert until `@/lib/store-review` decides a success moment has earned an ask. */}
        <ReviewPrompt />
        {/* TEMPORARY (Circles undo diagnostic): the on-screen HUD has been removed;
            the shared buffer in `@/lib/undo-debug` (counters + event lines) is now
            streamed to the laptop log server over the LAN instead. The passive root
            touch counter above still feeds it. Remove with the rest of the diagnostic. */}
      </SafeAreaProvider>
      </View>
    </GestureHandlerRootView>
  );
}
