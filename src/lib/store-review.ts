/**
 * App Store review prompt — the local attempt ledger and the policy that spends it.
 *
 * WHY THIS MODULE EXISTS AT ALL. `SKStoreReviewController` (what `expo-store-review` wraps) is a
 * WRITE-ONLY API: iOS caps it at three prompts per user per 365 days, silently no-ops past that, and
 * hands back NO callback — we never learn whether the sheet appeared, whether the user rated, or
 * whether the OS swallowed the call. Every attempt therefore has to be accounted for on OUR side, and
 * every ask has to be aimed at a moment worth spending, because there is no way to retry a wasted one.
 *
 * WHAT IT DOES. Three success moments call in here (see {@link StoreReviewTrigger}); this module
 * decides whether that moment may spend an ask, records the attempt in the synced `settings` table,
 * and fires the request AFTER the moment has settled. The tuning numbers are all named exported
 * constants at the top so changing the policy is a one-line edit rather than a code hunt.
 *
 * WHAT IT DELIBERATELY IS NOT. There is no engagement threshold, no "Rate Dunbar" Settings row, and no
 * pre-prompt happiness filter. The scope is the prompt plus a cooldown, on purpose.
 */

import { InteractionManager } from 'react-native';

/**
 * The repository, the launch counter and `expo-store-review` are all loaded LAZILY, inside the
 * functions that need them (the same `require(...) as typeof import(...)` form `db-handoff.ts` uses
 * for its native-only modules). This module is imported by the pairing screen and the answer-poll —
 * both of which sit in import graphs that deliberately never open SQLite or touch `expo-constants` —
 * so pulling those in at module scope would drag a whole database and a native constants bridge into
 * every one of their callers. Nothing here loads until a success moment actually fires a trigger.
 */
type Repository = typeof import('@/data/repository');
type OnboardingHints = typeof import('@/hooks/use-onboarding-hints');
type StoreReviewApi = typeof import('expo-store-review');

const repository = (): Repository => require('@/data/repository') as Repository;
const onboardingHints = (): OnboardingHints =>
  require('@/hooks/use-onboarding-hints') as OnboardingHints;
const storeReviewApi = (): StoreReviewApi => require('expo-store-review') as StoreReviewApi;

// ── Tuning ───────────────────────────────────────────────────────────────────
// Every number the policy depends on lives here. Nothing below reads a literal.

/** Milliseconds in a day — the unit the day-scale constants below are expressed in. */
const DAY_MS = 86_400_000;

/**
 * Minimum days between any two asks, whatever triggered them. Sits comfortably inside iOS's own
 * 365/3 budget (three asks a year is one per ~122 days), so our cooldown is the binding constraint
 * and the OS cap is only ever a backstop. Long enough that a user who ignored one prompt has had a
 * whole season of using the app before seeing another.
 */
export const STORE_REVIEW_COOLDOWN_DAYS = 110;

/**
 * Our SELF-IMPOSED cap on asks per rolling 365 days, deliberately one below iOS's hard cap of 3.
 * Staying under the OS limit means our ledger and the OS's agree: an ask we record as spent really
 * did get a chance to show a sheet, rather than being silently dropped for exceeding the system
 * budget (which we could never detect, since there is no callback).
 */
export const STORE_REVIEW_MAX_ASKS_PER_YEAR = 2;

/** The rolling window the cap is measured over — iOS's own accounting period. */
export const STORE_REVIEW_YEAR_DAYS = 365;

/**
 * How long to wait after the success moment before asking. The prompt should follow the good feeling
 * rather than land on top of it — a sheet that appears in the same frame as the success reads as an
 * interruption of it. Short enough that the moment is still the obvious context.
 */
export const STORE_REVIEW_SETTLE_DELAY_MS = 1_500;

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
 * ATTEMPTED (there is no way to know which ones the OS actually showed). Pruned to the rolling year
 * on every write so it can never grow past {@link STORE_REVIEW_MAX_ASKS_PER_YEAR} entries.
 */
export const STORE_REVIEW_ASKS_KEY = 'store_review_asks';

/**
 * Settings key marking the once-ever caught-up ask as spent ('1'). Separate from the ledger because
 * it answers a different question: the ledger says "when did we last ask", this says "the guaranteed
 * first ask is gone". Set only when that trigger actually spends an ask, so a build where the store
 * API is unavailable (TestFlight, simulator) doesn't burn it on a prompt that could never show.
 */
export const STORE_REVIEW_CAUGHT_UP_USED_KEY = 'store_review_caught_up_used';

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
  /** attempt timestamps from the ledger, in any order */
  asks: readonly number[];
  /** whether this app session has already spent an ask */
  askedThisSession: boolean;
  /** whether `expo-store-review` reports the in-app sheet is usable here */
  available: boolean;
  /** cold starts on this device, for the {@link STORE_REVIEW_MIN_APP_RUNS} guard */
  appRuns: number;
};

/**
 * Parse the stored ledger, tolerating anything that isn't a clean array of finite numbers. A
 * corrupted value must never crash a success path, and must never read as "we've asked a lot" either
 * — an unreadable ledger degrades to "we have no record", which the cooldown below then treats as
 * askable. That is the right failure direction: the OS cap still bounds the damage at three a year.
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
  // Nothing can show a sheet — web (the Mac app's embedded export), TestFlight, a simulator. Asking
  // anyway would fall through `expo-store-review`'s Linking fallback and eject the user to the store.
  if (!input.available) return false;
  // One ask per session, always. Two triggers can fire minutes apart in a single sitting.
  if (input.askedThisSession) return false;
  // Day-one guard: the first launches of a fresh install can't ask (see STORE_REVIEW_MIN_APP_RUNS).
  if (input.appRuns < STORE_REVIEW_MIN_APP_RUNS) return false;

  const recent = pruneAskLedger(input.asks, input.now);
  // Our self-imposed yearly cap, one under the OS's.
  if (recent.length >= STORE_REVIEW_MAX_ASKS_PER_YEAR) return false;
  // Cooldown since the most recent attempt.
  const last = recent[recent.length - 1];
  if (last !== undefined && input.now - last < STORE_REVIEW_COOLDOWN_DAYS * DAY_MS) return false;

  return true;
}

// ── Session state ────────────────────────────────────────────────────────────

/**
 * Whether this app session has already spent an ask. Module-scoped rather than persisted: "never
 * twice in one session" is about the sitting, and a fresh launch legitimately starts a new one (the
 * cooldown, which IS persisted, is what stops a relaunch from becoming a loophole).
 */
let askedThisSession = false;

/**
 * Whether the caught-up trigger has already been evaluated this session. The caught-up card is a page
 * in a swipe deck the user can land on repeatedly, so without this every swipe back onto it would
 * re-read the settings table to reach the same answer.
 */
let caughtUpEvaluatedThisSession = false;

/** Memoized availability — it cannot change within a session, and the check is a native round-trip. */
let availability: Promise<boolean> | null = null;

function isStoreReviewAvailable(): Promise<boolean> {
  // `isAvailableAsync()` — NOT `hasAction()` — is the correct gate. `hasAction()` is also true when
  // the app config merely carries a store URL, which routes `requestReview()` into its `Linking`
  // fallback and throws the user out of Dunbar into the App Store app. The whole point of the in-app
  // sheet is that it doesn't do that, so we ask for the sheet specifically.
  availability ??= Promise.resolve()
    .then(() => storeReviewApi().isAvailableAsync())
    .catch(() => false);
  return availability;
}

/** Reset all module-scoped session state. Tests only — production state is per-launch by design. */
export function resetStoreReviewSessionForTests(): void {
  askedThisSession = false;
  caughtUpEvaluatedThisSession = false;
  availability = null;
}

// ── Orchestration ────────────────────────────────────────────────────────────

/** Injectable seams, so the policy can be tested without a store, a clock, or a scheduler. */
export type StoreReviewDeps = {
  now: () => number;
  read: (key: string) => Promise<string | undefined>;
  write: (key: string, value: string) => Promise<void>;
  available: () => Promise<boolean>;
  appRuns: () => number;
  requestReview: () => Promise<void>;
  /** Run a task once the success moment has settled and no interaction is in flight. */
  schedule: (task: () => void) => void;
};

/**
 * Production scheduler: wait out {@link STORE_REVIEW_SETTLE_DELAY_MS}, then hand the request to
 * `InteractionManager` so it lands in an idle gap rather than on the interaction path. This codebase
 * has spent real effort keeping heavy work off that path, and a modal sheet is about as heavy an
 * interruption as there is.
 *
 * `runAfterInteractions` is starvable — a continuous gesture can hold it off indefinitely. That is a
 * feature here rather than a bug worth a fallback timer: a user who is mid-swipe is a user we should
 * not be interrupting, and a missed ask costs nothing (the trigger simply comes round again).
 */
function scheduleAfterMoment(task: () => void): void {
  setTimeout(() => {
    InteractionManager.runAfterInteractions(task);
  }, STORE_REVIEW_SETTLE_DELAY_MS);
}

function defaultDeps(): StoreReviewDeps {
  return {
    now: () => Date.now(),
    read: (key) => repository().getSetting(key),
    write: (key, value) => repository().setSetting(key, value),
    available: isStoreReviewAvailable,
    appRuns: () => onboardingHints().getAppRunCount(),
    requestReview: () => storeReviewApi().requestReview(),
    schedule: scheduleAfterMoment,
  };
}

/**
 * Consider spending an ask on `trigger`. Resolves `true` when an ask was BOOKED — the attempt is
 * recorded and the request is scheduled — not when a sheet was shown; iOS never tells us that.
 *
 * The ledger is written at DECISION time rather than after the request fires, deliberately. It makes
 * the accounting honest against an API that gives no confirmation, and it closes the window in which
 * two triggers moments apart could both pass the gate before either had recorded anything.
 *
 * Never throws: every success path that calls this is already complete, and a review prompt must
 * never be able to fail one.
 */
export async function maybeAskForReview(
  trigger: StoreReviewTrigger,
  overrides: Partial<StoreReviewDeps> = {},
): Promise<boolean> {
  const deps = { ...defaultDeps(), ...overrides };
  try {
    // Cheapest possible refusal, before any native call or DB read.
    if (askedThisSession) return false;
    if (!(await deps.available())) return false;

    // The caught-up card is the guaranteed first ask and is spent EXACTLY ONCE, ever. Checked before
    // the budget so a user who already spent it never pays for the settings reads below again.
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

    askedThisSession = true;
    await deps.write(STORE_REVIEW_ASKS_KEY, JSON.stringify(pruneAskLedger([...asks, now], now)));
    if (trigger === 'caught-up') await deps.write(STORE_REVIEW_CAUGHT_UP_USED_KEY, '1');

    deps.schedule(() => {
      void deps.requestReview().catch(() => {
        // The ask is already spent as far as our ledger is concerned, and there is nothing useful to
        // retry: a failing `requestReview` means the OS declined, which is indistinguishable from the
        // silent no-op it performs past its own cap.
      });
    });
    return true;
  } catch {
    // A settings read/write that failed must not take a completed success moment down with it.
    return false;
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
