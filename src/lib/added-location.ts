/**
 * Pure decision logic for the "stamp where a contact was added" flow and its
 * pre-permission priming (soft-ask). Framework-agnostic and side-effect-free —
 * no expo-location, no database, no React — so the branching is unit-testable in
 * isolation. The hook (`use-added-location`) wires these decisions to the real
 * permission API, the priming modal, and the repository patch.
 */

/**
 * Settings key persisting that the user explicitly declined the location soft-ask
 * ("Not now"). Once set we NEVER auto-prime again — a soft-ask that keeps coming
 * back defeats its purpose. Settings ▸ Privacy ▸ Location is the way back: turning
 * that row on clears this key and asks the OS immediately. Stored as the string '1'.
 *
 * DEVICE-LOCAL (`data/device-local-settings.ts`): a permission decision belongs to
 * one device's OS, and the decline path leaves that device's one-shot system prompt
 * unspent, so a peer must never adopt it.
 */
export const LOCATION_PRIMING_DECLINED_KEY = 'location_priming_declined';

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
