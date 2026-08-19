/**
 * App Store review prompt — the local attempt ledger and the policy that spends it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * READ THIS BEFORE DELETING THE NATIVE BRANCH BELOW. It looks like dead code. It is not.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * This module has TWO ways to ask, picked at runtime by {@link probeNativeSheet}:
 *
 *   1. `SKStoreReviewController`'s in-app sheet, via the `ExpoStoreReview` native module.
 *      LIVE AS OF THE 1.5.0 BINARY. `expo-store-review` was added in that build, so `ios/Podfile.lock`
 *      now provides the module and the probe below starts finding it — which is exactly the
 *      self-upgrade this design was written for, and it happened with NO code change here. On any
 *      OLDER binary (1.3.1 and before) the probe still returns `null` and path 2 runs instead, so
 *      both paths remain reachable in the field until every user has updated.
 *
 *   2. A consented deep link: an in-app {@link ConfirmDialog} and, only if the user says yes,
 *      `Linking.openURL` to the App Store's write-review page. Pure JavaScript, so it shipped over
 *      the air. This is what users still on an older binary get, and what a TestFlight build gets
 *      (see {@link isSheetUsable}).
 *
 * WHY A PROBE IS SAFE WHEN AN IMPORT IS NOT. `expo-store-review`'s own binding does
 * `requireNativeModule('ExpoStoreReview')` at module scope — the THROWING variant. On a binary
 * lacking the module that throw happens during module evaluation, where Metro's `guardedLoadModule`
 * hands it to `ErrorUtils.reportFatalError` WITHOUT rethrowing: a fatal crash that no `try/catch` in
 * our code can intercept. That is exactly what took the Today tab down once already. We therefore
 * never import that package. We call `requireOptionalNativeModule` instead — the non-throwing
 * sibling, which returns `null` for a missing module — and talk to the native module directly.
 * See `AGENTS.md` for the full post-mortem.
 *
 * WHAT THE POLICY IS FOR. Asking costs the user something either way: the sheet interrupts, and the
 * deep link interrupts AND asks them to leave the app. So the numbers under "Tuning" bound how often
 * we may do that. They are NOT inherited from Apple's invisible three-per-year quota, which governed
 * the sheet and has no bearing on a deep link — each one is re-derived from "how often may we
 * interrupt someone and ask them to leave", and says so.
 *
 * WHAT IT DELIBERATELY IS NOT. There is no engagement threshold, no "Rate Dunbar" Settings row, and
 * no pre-prompt happiness filter. The scope is the prompt plus a cooldown, on purpose.
 */

import { InteractionManager, Linking, Platform } from 'react-native';

import { INVITE_URL } from '@/lib/invite-copy';

/**
 * The repository, the launch counter, the consent dialog and `expo` itself are all loaded LAZILY,
 * inside the functions that need them (the same `require(...) as typeof import(...)` form
 * `db-handoff.ts` uses for its native-only modules). This module is imported by the pairing screen
 * and the answer-poll — both of which sit in import graphs that deliberately never open SQLite or
 * touch `expo-constants` — so pulling those in at module scope would drag a whole database and a
 * native constants bridge into every one of their callers. `expo` matters here specifically: its
 * entry reaches `expo-constants` through `environment/ExpoGo`, which is one of the things the
 * answer-poll's graph is kept clear of. Nothing here loads until a success moment fires a trigger.
 */
type Repository = typeof import('@/data/repository');
type OnboardingHints = typeof import('@/hooks/use-onboarding-hints');
type ExpoCore = typeof import('expo');
type ReviewPromptStore = typeof import('@/hooks/use-review-prompt');

const repository = (): Repository => require('@/data/repository') as Repository;
const onboardingHints = (): OnboardingHints =>
  require('@/hooks/use-onboarding-hints') as OnboardingHints;
const expoCore = (): ExpoCore => require('expo') as ExpoCore;
const reviewPromptStore = (): ReviewPromptStore =>
  require('@/hooks/use-review-prompt') as ReviewPromptStore;

// ── Tuning ───────────────────────────────────────────────────────────────────
// Every number the policy depends on lives here. Nothing below reads a literal.

/** Milliseconds in a day — the unit the day-scale constants below are expressed in. */
const DAY_MS = 86_400_000;

/**
 * Minimum days between any two asks, whatever triggered them.
 *
 * RE-DERIVED, not inherited. The sheet-era value (110) was chosen to sit inside iOS's 365/3 ≈ 122-day
 * budget so our cooldown would bind before the OS's invisible cap. A deep link has no OS cap, so that
 * justification is gone and the number has to stand on its own.
 *
 * It now answers one question: how long should someone who has already been interrupted be left
 * alone? A season. Ninety days is long enough that a user who said "Not now" has spent months using
 * the app before being asked again — so the second ask is about a different stretch of their life
 * with Dunbar, not a retry of the first — and short enough that a genuinely delighted long-term user
 * can still be asked twice in a year.
 */
export const STORE_REVIEW_COOLDOWN_DAYS = 90;

/**
 * Cap on asks per rolling 365 days.
 *
 * RE-DERIVED, not inherited. The sheet-era cap was also 2, but for a reason that no longer exists —
 * it was deliberately one below iOS's hard cap of 3 so our ledger and the OS's would agree about
 * which asks really got a chance to show. Nothing caps a deep link but us.
 *
 * Two survives on its own merits, and is doing different work now: the cooldown alone would permit
 * four asks a year, so this is the backstop that says even a user who keeps hitting success moments
 * across a year gets at most one follow-up beyond their guaranteed first ask. A third interruption
 * inside twelve months is nagging, and nagging someone to go write a review is how you earn the
 * review you didn't want.
 */
export const STORE_REVIEW_MAX_ASKS_PER_YEAR = 2;

/** The rolling window the cap is measured over. */
export const STORE_REVIEW_YEAR_DAYS = 365;

/**
 * How long to wait after the success moment before asking. The prompt should follow the good feeling
 * rather than land on top of it — anything appearing in the same frame as the success reads as an
 * interruption of it rather than a response to it.
 *
 * LENGTHENED from the sheet-era 1500ms. What we now put on screen is a QUESTION the user has to read
 * and answer, not a sheet they can flick away, and a question needs them to have finished absorbing
 * the success first. Still short enough that the moment is obviously the context.
 */
export const STORE_REVIEW_SETTLE_DELAY_MS = 2_000;

/**
 * DAY-ONE GUARD: cold starts required on this device before ANY ask is allowed (`0` would disable it).
 *
 * The caught-up Today card is reachable by a brand-new user the moment onboarding finishes — with an
 * empty deck the card is the FIRST page of the Today tab, not the reward at the end of a daily run —
 * so without this the guaranteed first ask gets spent on a user who has done nothing yet. Three means
 * the first two launches can't ask, which rules out that fresh-install path while still leaving the
 * first ask early enough to be about a user who is actually using the app. Free to evaluate:
 * `app_run_count` is already persisted per device and already held in memory by
 * `use-onboarding-hints`.
 *
 * This one is NOT quota-derived and carries over unchanged — it was always about the user's history
 * with the app rather than about Apple's accounting. If anything it matters more now: the ask ends in
 * a request to leave the app, and asking that of someone three minutes into their first session is
 * worse than wasting a sheet on them.
 *
 * KNOWN TENSION, left deliberately unresolved: the guard is written for the caught-up card, which a
 * user reaches with ZERO effort, but it applies to every trigger — including {@link noteDevicePaired},
 * which a user can only reach by doing real cross-device work. A Mac-first user is shown a pairing QR
 * during the DESKTOP's own onboarding, so their phone can plausibly pair on run 1 or 2 and be refused
 * here. Exempting pairing is a one-line change at the `shouldAskForReview` call in
 * {@link maybeAskForReview}; it has not been made, because it is a policy call, not a bug.
 */
export const STORE_REVIEW_MIN_APP_RUNS = 3;

/**
 * Settings key holding the attempt ledger: a JSON array of epoch-ms timestamps, one per ask we
 * DELIVERED. Pruned to the rolling year on every write so it can never grow past
 * {@link STORE_REVIEW_MAX_ASKS_PER_YEAR} entries.
 */
export const STORE_REVIEW_ASKS_KEY = 'store_review_asks';

/**
 * Settings key marking the once-ever caught-up ask as spent ('1'). Separate from the ledger because
 * it answers a different question: the ledger says "when did we last ask", this says "the guaranteed
 * first ask is gone". Written at the same moment the ledger is, so an ask we never managed to deliver
 * doesn't burn it.
 */
export const STORE_REVIEW_CAUGHT_UP_USED_KEY = 'store_review_caught_up_used';

/** The App Store's write-review deep link. */
export const STORE_REVIEW_URL = `${INVITE_URL}?action=write-review`;

// ── Pure policy ──────────────────────────────────────────────────────────────

/** Which success moment is asking to spend an ask. */
export type StoreReviewTrigger =
  /** the Today tab's "Great job, you're up to date" card — the guaranteed FIRST ask, once ever */
  | 'caught-up'
  /** a friend answered an Assistant info request and the answer was written to their contact */
  | 'assistant-answer'
  /** this phone finished pairing with a Mac and both devices converged on the union */
  | 'device-paired';

/** Everything {@link shouldAskForReview} is a pure function of. */
export type StoreReviewDecisionInput = {
  /** now, epoch ms */
  now: number;
  /** delivered-ask timestamps from the ledger, in any order */
  asks: readonly number[];
  /** whether this app session has already spent an ask */
  askedThisSession: boolean;
  /** whether this is a platform where asking makes sense at all (see {@link isAskablePlatform}) */
  available: boolean;
  /** cold starts on this device, for the {@link STORE_REVIEW_MIN_APP_RUNS} guard */
  appRuns: number;
};

/**
 * Parse the stored ledger, tolerating anything that isn't a clean array of finite numbers. A
 * corrupted value must never crash a success path, and must never read as "we've asked a lot" either
 * — an unreadable ledger degrades to "we have no record", which the cooldown below then treats as
 * askable. That is the right failure direction: the per-session lock still bounds the damage to one
 * prompt per launch.
 */
export function parseAskLedger(raw: string | undefined | null): number[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  } catch {
    return [];
  }
}

/** The ledger as it should be persisted: only asks inside the rolling year, oldest first. */
export function pruneAskLedger(asks: readonly number[], now: number): number[] {
  const cutoff = now - STORE_REVIEW_YEAR_DAYS * DAY_MS;
  return asks.filter((at) => at > cutoff).sort((a, b) => a - b);
}

/**
 * PURE gate: may this moment spend an ask? Checks run cheapest-first and each one is independently
 * sufficient to refuse, so the caller never has to interpret a composite reason.
 *
 * Note what is NOT here: whether the trigger itself is eligible (the caught-up card's once-ever flag)
 * lives with the trigger, because it is a fact about that trigger rather than about the ask budget.
 */
export function shouldAskForReview(input: StoreReviewDecisionInput): boolean {
  // Nowhere to send them, or nowhere worth sending them from. See `isAskablePlatform`.
  if (!input.available) return false;
  // One ask per session, always. Two triggers can fire minutes apart in a single sitting.
  if (input.askedThisSession) return false;
  // Day-one guard: the first launches of a fresh install can't ask (see STORE_REVIEW_MIN_APP_RUNS).
  if (input.appRuns < STORE_REVIEW_MIN_APP_RUNS) return false;

  const recent = pruneAskLedger(input.asks, input.now);
  // Yearly backstop.
  if (recent.length >= STORE_REVIEW_MAX_ASKS_PER_YEAR) return false;
  // Cooldown since the most recent delivered ask.
  const last = recent[recent.length - 1];
  if (last !== undefined && input.now - last < STORE_REVIEW_COOLDOWN_DAYS * DAY_MS) return false;

  return true;
}

/**
 * Is this a platform where asking makes sense at all?
 *
 * This used to mean "can iOS show the review sheet". With a deep link it means something simpler and
 * entirely local: would opening the App Store app be a sensible thing to do from here? False on web,
 * which is what the Mac desktop app embeds — a Mac user has no iOS App Store app to be sent to, and
 * the review we want is for the iPhone app they may not even have.
 */
export function isAskablePlatform(): boolean {
  return Platform.OS !== 'web';
}

// ── The native sheet probe ───────────────────────────────────────────────────

/**
 * The slice of `ExpoStoreReview` we use. Declared here rather than imported because we must never
 * import the `expo-store-review` package — see this file's header for why that import is fatal.
 *
 * `isAvailableAsync` is optional so a future module that drops or renames it degrades to "assume
 * usable" rather than to a type error at build time on a surface we cannot exercise today.
 */
type StoreReviewSheet = {
  isAvailableAsync?: () => Promise<boolean>;
  requestReview: () => Promise<void>;
};

/** Probed at most once per launch: a binary's module registry cannot change while it runs. */
let sheetProbed = false;
let nativeSheet: StoreReviewSheet | null = null;

/**
 * Look for the in-app review sheet in the RUNNING binary. Returns `null` on 1.3.1 and earlier, and a
 * live module from 1.5.0 on, which is where `expo-store-review` was added — the entire self-upgrade
 * mechanism described in this file's header. Nothing had to change here for that to happen;
 * `requireOptionalNativeModule` simply started finding `ExpoStoreReview` in the registry.
 *
 * Cannot throw. `requireOptionalNativeModule` wraps its own resolution in a `try/catch` and reaches
 * the registry through `TurboModuleRegistry.get` (the nullable variant, not the `getEnforcing` one
 * that throws). The `try` here is belt-and-braces around the `require('expo')` itself, which is a
 * cache hit in practice — the router entry imports `expo` long before any success moment can fire a
 * trigger — but a review prompt is never worth a risk.
 */
function probeNativeSheet(): StoreReviewSheet | null {
  if (sheetProbed) return nativeSheet;
  sheetProbed = true;
  try {
    nativeSheet = expoCore().requireOptionalNativeModule<StoreReviewSheet>('ExpoStoreReview');
  } catch {
    nativeSheet = null;
  }
  return nativeSheet;
}

/**
 * Whether a probed sheet is actually usable here. `isAvailableAsync()` — NOT `hasAction()` — is the
 * correct gate: `hasAction()` is also true when the app config merely carries a store URL, which
 * routes the request into a Linking fallback we want to own ourselves, with consent, rather than have
 * happen behind our back. A module that reports unusable falls through to the consent dialog, which
 * still works there.
 *
 * WHAT `isAvailableAsync` ACTUALLY REPORTS, since the answer is narrower than the name suggests: it
 * is `!isRunningFromTestFlight()` and nothing else. So it is FALSE only on TestFlight, and TRUE on
 * the App Store, on a dev build, and on the simulator. Note the simulator case — the sheet path is
 * taken there and `requestReview` resolves, but iOS draws nothing, so a simulator run records a
 * delivered ask the tester never saw. That is a testing artifact, not a production one; verify the
 * sheet on a real device or an App Store build, never on the simulator.
 */
async function isSheetUsable(sheet: StoreReviewSheet): Promise<boolean> {
  if (typeof sheet.isAvailableAsync !== 'function') return true;
  try {
    return await sheet.isAvailableAsync();
  } catch {
    return false;
  }
}

// ── Session state ────────────────────────────────────────────────────────────

/**
 * Whether this app session has already spent an ask. Module-scoped rather than persisted: "never
 * twice in one session" is about the sitting, and a fresh launch legitimately starts a new one (the
 * cooldown, which IS persisted, is what stops a relaunch from becoming a loophole).
 */
let askedThisSession = false;

/**
 * Whether an evaluation is between its first `await` and its verdict.
 *
 * THIS IS THE ORDERING GUARD, and it is load-bearing. `askedThisSession` alone is not enough: the
 * evaluation below awaits a settings read before it decides, so two triggers firing in the same tick
 * would both get past the `askedThisSession` check, both read the same ledger, and both decide to
 * ask. The sheet-era code closed that window by writing the ledger at DECISION time — but we now
 * deliberately write it on DELIVERY (so a prompt we failed to open doesn't cost the user an ask),
 * which reopens the window unless something else holds it shut. This flag does, synchronously, with
 * no await between the test and the set.
 */
let evaluationInFlight = false;

/**
 * Whether the caught-up trigger has already been evaluated this session. The caught-up card is a page
 * in a swipe deck the user can land on repeatedly, so without this every swipe back onto it would
 * re-read the settings table to reach the same answer.
 */
let caughtUpEvaluatedThisSession = false;

/** Reset all module-scoped session state. Tests only — production state is per-launch by design. */
export function resetStoreReviewSessionForTests(): void {
  askedThisSession = false;
  evaluationInFlight = false;
  caughtUpEvaluatedThisSession = false;
  sheetProbed = false;
  nativeSheet = null;
}

// ── Orchestration ────────────────────────────────────────────────────────────

/** Injectable seams, so the policy can be tested without a store, a clock, a dialog or a scheduler. */
export type StoreReviewDeps = {
  now: () => number;
  read: (key: string) => Promise<string | undefined>;
  write: (key: string, value: string) => Promise<void>;
  available: () => boolean;
  appRuns: () => number;
  /** The in-app review sheet if the running binary has one, else `null`. */
  sheet: () => StoreReviewSheet | null;
  /** Ask the user, in-app, whether they're willing to go to the App Store. */
  requestConsent: () => Promise<boolean>;
  /** Open the write-review page. Resolves whether the OS accepted the URL. */
  openReviewPage: () => Promise<boolean>;
  /**
   * Run a task once the success moment has settled and no interaction is in flight.
   *
   * The task returns a promise that production deliberately drops on the floor — nothing upstream may
   * wait on a review prompt. It is returned anyway so a test can hold it and assert on what delivery
   * did, instead of racing a fire-and-forget chain across test boundaries.
   */
  schedule: (task: () => Promise<void>) => void;
};

/**
 * Production scheduler: wait out {@link STORE_REVIEW_SETTLE_DELAY_MS}, then hand the prompt to
 * `InteractionManager` so it lands in an idle gap rather than on the interaction path. This codebase
 * has spent real effort keeping heavy work off that path, and a modal dialog is about as heavy an
 * interruption as there is.
 *
 * `runAfterInteractions` is starvable — a continuous gesture can hold it off indefinitely. That is a
 * feature here rather than a bug worth a fallback timer: a user who is mid-swipe is a user we should
 * not be interrupting, and a missed ask costs nothing (the trigger simply comes round again).
 */
function scheduleAfterMoment(task: () => Promise<void>): void {
  setTimeout(() => {
    InteractionManager.runAfterInteractions(() => {
      void task();
    });
  }, STORE_REVIEW_SETTLE_DELAY_MS);
}

/** Open the App Store write-review page, reporting whether the OS took it. */
async function openReviewPage(): Promise<boolean> {
  try {
    await Linking.openURL(STORE_REVIEW_URL);
    return true;
  } catch {
    // No handler, or the OS refused. The user consented and got nothing, so the caller declines to
    // charge them an ask for it.
    return false;
  }
}

function defaultDeps(): StoreReviewDeps {
  return {
    now: () => Date.now(),
    read: (key) => repository().getSetting(key),
    write: (key, value) => repository().setSetting(key, value),
    available: isAskablePlatform,
    appRuns: () => onboardingHints().getAppRunCount(),
    sheet: probeNativeSheet,
    requestConsent: () => reviewPromptStore().requestReviewConsent(),
    openReviewPage,
    schedule: scheduleAfterMoment,
  };
}

/**
 * Record a DELIVERED ask: the ledger entry that starts the cooldown, plus the caught-up trigger's
 * once-ever flag when that's what spent it.
 *
 * Re-reads the ledger rather than reusing the copy the decision was made from, so the persisted value
 * is built from what's actually stored at write time. Stamped with the delivery time, not the decision
 * time — the cooldown should run from when the user was actually interrupted.
 */
async function recordDeliveredAsk(
  trigger: StoreReviewTrigger,
  deps: StoreReviewDeps,
): Promise<void> {
  const now = deps.now();
  const asks = parseAskLedger(await deps.read(STORE_REVIEW_ASKS_KEY));
  await deps.write(STORE_REVIEW_ASKS_KEY, JSON.stringify(pruneAskLedger([...asks, now], now)));
  if (trigger === 'caught-up') await deps.write(STORE_REVIEW_CAUGHT_UP_USED_KEY, '1');
}

/**
 * Put the ask in front of the user and account for what happened.
 *
 * WHAT COUNTS AS A DELIVERED ASK, and why:
 *   - the native sheet's `requestReview()` resolved — the OS took the call. It never tells us more
 *     than that, so this is the most that can ever be known on that path.
 *   - the user DECLINED the dialog. This is the important one: a decline is a completed interruption,
 *     and if it didn't start the cooldown we would ask again next launch, so the people least
 *     interested in reviewing us would be the ones asked most often. Declining costs an ask on
 *     purpose.
 *   - the user consented AND the store actually opened.
 *
 * What does NOT count: the user consented and `openURL` failed. They said yes and we broke; charging
 * them 90 days of cooldown for our own failure would be backwards. `askedThisSession` still holds, so
 * this cannot become a retry loop inside one sitting.
 *
 * Never throws. Every caller is a success path that has already completed.
 */
async function deliverAsk(trigger: StoreReviewTrigger, deps: StoreReviewDeps): Promise<void> {
  try {
    // Live from 1.5.0 on; null on 1.3.1 and earlier (see this file's header).
    const sheet = deps.sheet();
    if (sheet && (await isSheetUsable(sheet))) {
      await sheet.requestReview();
      await recordDeliveredAsk(trigger, deps);
      return;
    }

    // Today's path. The ejection to the App Store is CONSENTED — never silent.
    const consented = await deps.requestConsent();
    if (!consented) {
      await recordDeliveredAsk(trigger, deps);
      return;
    }
    if (await deps.openReviewPage()) await recordDeliveredAsk(trigger, deps);
  } catch {
    // A failed settings write, or a sheet that rejected, must not take a completed success moment
    // down with it. The session lock means the worst case is one un-recorded ask.
  }
}

/**
 * Consider spending an ask on `trigger`. Resolves `true` when an ask was COMMITTED — the prompt is
 * scheduled and no other trigger may ask this session — not when the user was asked, and certainly
 * not when they reviewed us.
 *
 * Never throws: every success path that calls this is already complete, and a review prompt must
 * never be able to fail one.
 */
export async function maybeAskForReview(
  trigger: StoreReviewTrigger,
  overrides: Partial<StoreReviewDeps> = {},
): Promise<boolean> {
  const deps = { ...defaultDeps(), ...overrides };
  // Synchronous, no await between the test and the set — see `evaluationInFlight`.
  if (askedThisSession || evaluationInFlight) return false;
  evaluationInFlight = true;
  try {
    // Cheapest possible refusal, before any DB read.
    if (!deps.available()) return false;

    // The caught-up card is the guaranteed first ask and is spent EXACTLY ONCE, ever. Checked before
    // the budget so a user who already spent it never pays for the ledger read below again.
    if (trigger === 'caught-up') {
      const used = await deps.read(STORE_REVIEW_CAUGHT_UP_USED_KEY);
      if (used === '1') return false;
    }

    const now = deps.now();
    const asks = parseAskLedger(await deps.read(STORE_REVIEW_ASKS_KEY));
    if (
      !shouldAskForReview({
        now,
        asks,
        askedThisSession,
        available: true,
        appRuns: deps.appRuns(),
      })
    ) {
      return false;
    }

    // COMMIT. Synchronous and before the hand-off, so nothing else can ask this session even though
    // the ledger write is still minutes away (it happens on delivery, not here).
    askedThisSession = true;
    deps.schedule(() => deliverAsk(trigger, deps));
    return true;
  } catch {
    // A settings read that failed must not take a completed success moment down with it.
    return false;
  } finally {
    evaluationInFlight = false;
  }
}

// ── Trigger entry points ─────────────────────────────────────────────────────
//
// Fire-and-forget by contract. Each is called from a path that has ALREADY succeeded, so none of them
// may reject, block, or otherwise be observable by its caller.

/**
 * The user reached the Today tab's "Great job, you're up to date" card. The guaranteed first ask:
 * every user gets here, which is what makes it a reliable place to spend ask #1.
 */
export function noteCaughtUpReached(): void {
  if (caughtUpEvaluatedThisSession) return;
  caughtUpEvaluatedThisSession = true;
  void maybeAskForReview('caught-up');
}

/**
 * A friend answered an Assistant info request and the answer was WRITTEN to their contact — Dunbar
 * did the thing it promises, without the user lifting a finger. Only called when a field actually
 * changed; an answer whose every field was manually protected changed nothing worth celebrating.
 */
export function noteAssistantAnswerApplied(): void {
  void maybeAskForReview('assistant-answer');
}

/**
 * This phone finished pairing with a Mac: the union was committed here, the pairing record was
 * persisted, and the Mac acknowledged the converge so BOTH devices hold the same data.
 *
 * The best-earned moment the app has. Pairing is deliberate, multi-device work — find the Mac app,
 * open its Pair devices panel, scan a QR, wait out a merge — and it ends on a screen that reports
 * exactly what the user just gained ("N people now on this device"). Unlike the routine sync this
 * replaced, it can't fire on a background pass the user never asked for: there is no such thing as an
 * accidental pairing.
 *
 * The CALLER owns "did it genuinely succeed" (see `applyAndCloseLoop` in `app/import.tsx`), because
 * every fact that decides it — the local commit, the persisted record, the peer's converge ack — is
 * screen state that never reaches this module. Notably a converge that did NOT ack is excluded: the
 * phone is paired, but the screen is telling the user to go finish the job on their Mac, and handing
 * someone homework is not the moment to ask them for a review.
 */
export function noteDevicePaired(): void {
  void maybeAskForReview('device-paired');
}
