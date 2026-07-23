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
 * back defeats its purpose. (A future Settings toggle could clear this to re-offer
 * it; that's out of scope here.) Stored as the string '1'.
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
  // to a prompt the OS will suppress. (A Settings-deep-link variant is a possible
  // future nicety; we simply skip for now.)
  if (status === 'denied' || !canAskAgain) return 'skip';
  // Undetermined: only prime if the user hasn't already waved us off.
  return input.declined ? 'skip' : 'prime';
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
