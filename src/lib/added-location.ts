/**
 * Pure decision logic for the "stamp where a contact was added" flow and its
 * pre-permission priming (soft-ask). Framework-agnostic and side-effect-free —
 * no expo-location, no database, no React — so the branching is unit-testable in
 * isolation. Three hooks wire these decisions to the real permission API, the
 * priming modal and the repository patch: `use-added-location` (the add flow),
 * `use-location-setting` (Settings ▸ Privacy ▸ Location) and
 * `use-where-location-hint` (the Where empty-place explainer). Every threshold they
 * share lives here rather than in any one of them.
 */

/**
 * Settings key counting how many times the user has declined the location soft-ask
 * ("Not now"). Settings ▸ Privacy ▸ Location is the way back from any count: turning
 * that row on resets it to '0' and asks the OS immediately.
 *
 * Two callers read it against DIFFERENT caps ({@link ADD_FLOW_DECLINE_CAP},
 * {@link WHERE_HINT_DECLINE_CAP}) because they cost the user different amounts — see
 * each constant. Stored as a decimal string; it began as a '0'/'1' flag, and both of
 * those are already valid counts, so widening it needed no data migration. Everything
 * else a stored value could be is handled at the read — see {@link parseDeclineCount}.
 *
 * DEVICE-LOCAL (`data/device-local-settings.ts`): a permission decision belongs to
 * one device's OS, and the decline path leaves that device's one-shot system prompt
 * unspent, so a peer must never adopt it.
 */
export const LOCATION_PRIMING_DECLINED_KEY = 'location_priming_declined';

/**
 * Declines the ADD-CONTACT flow tolerates before it stops priming. One: that soft-ask
 * arrives unbidden in the middle of a task the user started for another reason, so a
 * single "Not now" is a complete answer and asking twice is nagging.
 */
export const ADD_FLOW_DECLINE_CAP = 1;

/**
 * Declines the Where empty-place explainer tolerates. Three, because it costs less to
 * refuse: it is an inline line on a card, not a modal, and it only appears on a place
 * the user deliberately searched. Ignoring it is a glance rather than an interruption,
 * so it is worth a couple more chances to land — but it must still end, hence a cap.
 */
export const WHERE_HINT_DECLINE_CAP = 3;

/**
 * Read the stored decline count. Absent, empty, non-numeric and negative all mean
 * ZERO, so a value this flow never wrote can only fail toward asking rather than
 * toward silently suppressing the feature forever. Fractions floor, keeping the
 * `>= cap` comparisons whole.
 */
export function parseDeclineCount(raw: string | null | undefined): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

/**
 * The subset of an `expo-location` permission response this flow cares about.
 * `status` is the OS grant state; `canAskAgain` is false once iOS/Android will no
 * longer surface a system prompt (a hard denial) — asking then is a dead prompt.
 */
export type PermissionState = {
  status: 'granted' | 'denied' | 'undetermined';
  canAskAgain: boolean;
};

/**
 * What the add-location flow should do next, given the current OS permission and
 * whether the user has previously declined the soft-ask:
 *   - `capture` — permission already granted: skip the modal, capture silently.
 *   - `prime`   — not yet asked (undetermined) AND not previously declined: show
 *                 the in-app priming modal BEFORE any OS prompt.
 *   - `skip`    — do nothing: OS-denied / can't-ask-again (never fire a dead
 *                 prompt), or the user already declined the soft-ask (don't nag).
 */
export type PrimingAction = 'capture' | 'prime' | 'skip';

/**
 * Decide the next step of the add-location flow. Never prompts, never persists —
 * pure branching the caller acts on.
 */
export function nextPrimingAction(input: {
  permission: PermissionState;
  declined: boolean;
}): PrimingAction {
  const { status, canAskAgain } = input.permission;
  if (status === 'granted') return 'capture';
  // Hard denial or an OS that won't ask again → never show a soft-ask that leads
  // to a prompt the OS will suppress. Settings ▸ Privacy ▸ Location deep-links
  // these users to iOS Settings, which is the only route left (see
  // {@link locationRowState}); the add flow itself stays silent.
  if (status === 'denied' || !canAskAgain) return 'skip';
  // Undetermined: only prime if the user hasn't already waved us off.
  return input.declined ? 'skip' : 'prime';
}

/**
 * How the Settings ▸ Privacy ▸ Location row should present and behave, given the
 * live OS permission. Three states because the routes out of them genuinely differ:
 *
 *   - `granted` — reads as on. The OS grant is the single source of truth (there is
 *     deliberately no second local "capture enabled" flag that could disagree with
 *     it), so the only way to turn it off is iOS Settings.
 *   - `ask`     — undetermined and the OS will still ask: the one-shot system
 *     prompt is UNSPENT. Reachable by declining the soft-ask (which returns before
 *     `requestForegroundPermissionsAsync` ever runs) or by never having added a
 *     contact. Tapping the row can therefore clear the decline and ask for real.
 *   - `blocked` — denied, or the OS won't ask again: the prompt is SPENT, only
 *     reachable by accepting the soft-ask and then refusing the system dialog. iOS
 *     Settings is the only route.
 *
 * The `ask`/`blocked` split is load-bearing and must not be collapsed: iOS lists an
 * app under Privacy ▸ Location Services only once it has actually requested, so
 * deep-linking an `ask` user would land them on a screen with no Dunbar row at all.
 *
 * Deliberately does NOT take the decline flag. It changes neither the presentation
 * (neither non-granted state reads as on) nor the action (tapping in `ask` clears
 * the key whether or not it was set), so taking it would only invite the two reads
 * to drift.
 */
export type LocationRowState = 'granted' | 'ask' | 'blocked';

export function locationRowState(permission: PermissionState): LocationRowState {
  if (permission.status === 'granted') return 'granted';
  if (permission.status === 'denied' || !permission.canAskAgain) return 'blocked';
  return 'ask';
}

/**
 * What the Where tab's empty searched-place card ("No meet-ups here yet.") should
 * offer alongside that line, given the live permission and the decline count:
 *
 *   - `none`     — say nothing. Already granted (there is no offer left to make),
 *     the permission read hasn't landed yet, or the user has declined
 *     {@link WHERE_HINT_DECLINE_CAP} times and is done being asked.
 *   - `prime`    — the system prompt is UNSPENT: offer the explainer, which opens the
 *     soft-ask. The OS prompt only ever fires from inside that, never from this card
 *     directly — an unexplained permission dialog on a search result is exactly what
 *     this hint exists to prevent.
 *   - `settings` — the prompt is SPENT, so a soft-ask would lead to a dialog the OS
 *     suppresses. Deep-link iOS Settings instead, as the Settings row does.
 *
 * The cap gates only `prime`. `settings` is a statement about a state the user built
 * deliberately (they accepted a soft-ask, then refused the system dialog) plus its one
 * repair route, and the two barely co-occur anyway: reaching `blocked` runs through
 * either the modal or the Settings row, and the row resets the count on its way past.
 */
export type WhereLocationHint = 'none' | 'prime' | 'settings';

export function whereLocationHint(input: {
  state: LocationRowState | null;
  declineCount: number;
}): WhereLocationHint {
  if (input.state === null || input.state === 'granted') return 'none';
  if (input.state === 'blocked') return 'settings';
  return input.declineCount >= WHERE_HINT_DECLINE_CAP ? 'none' : 'prime';
}

/** Default cap for the one-shot position fix so add-flow follow-up never hangs. */
export const ADDED_LOCATION_CAPTURE_TIMEOUT_MS = 8_000;

/**
 * Resolve `promise`, or `null` if it doesn't settle within `ms`. Used to bound
 * the GPS fix so a slow/again-never-resolving `getCurrentPositionAsync` can't
 * leave a dangling capture — the contact is already created regardless.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
