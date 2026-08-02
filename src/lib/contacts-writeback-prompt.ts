/**
 * Pure model for the first manual-edit "Let Dunbar update my Contacts" opt-in
 * modal (desktop only). No I/O and no React — just the persistence key, the
 * gating predicate, and the shared copy — so the modal component stays thin and
 * this is unit-testable in isolation. Mirrors `assistant-intro.ts` (the
 * info-assistant first-run flag) for the don't-ask-again pattern.
 */

/**
 * Settings key: the flag marking the write-back opt-in prompt as PERMANENTLY
 * suppressed ('1'). Persisted in the SYNCED settings table (via `getSetting`/
 * `setSetting`), exactly like `ASSISTANT_INTRO_FLAG_KEY`, so the choice follows
 * the user across devices.
 *
 * Set ONLY when the user taps "Don't ask again" — a deliberate, permanent
 * suppression. "Enable" does NOT set it: enabling already hides the modal via
 * the live `!writebackEnabled` gate, so if the user later DISABLES write-back
 * the prompt re-arms and can reappear on the next manual edit. "Not now" also
 * leaves it unset (dismiss-only). A cleared value ('0'/unset) re-arms it.
 */
export const CONTACTS_WRITEBACK_PROMPT_SEEN_KEY = 'contacts_writeback_prompt_seen';

/** Whether the opt-in prompt has already been handled, given the raw stored flag. */
export function isContactsWritebackPromptSeen(flag: string | undefined): boolean {
  return flag === '1';
}

/**
 * PURE gate: whether to show the first manual-edit opt-in modal. It shows ONLY
 * when running inside the desktop shell, the user hasn't PERMANENTLY dismissed
 * the prompt ("Don't ask again"), AND write-back isn't currently enabled — so it
 * never appears on mobile / standalone web, never returns after a deliberate
 * "Don't ask again", and never nags a user who currently has write-back on
 * (whether from Settings or a prior Enable). Because the gate keys off the LIVE
 * `writebackEnabled` (not a sticky flag), turning write-back OFF re-arms it.
 */
export function shouldPromptContactsWriteback(params: {
  isDesktop: boolean;
  promptSeen: boolean;
  writebackEnabled: boolean;
}): boolean {
  return params.isDesktop && !params.promptSeen && !params.writebackEnabled;
}

/** Title for the opt-in modal. */
export const CONTACTS_WRITEBACK_PROMPT_TITLE = 'Keep your Mac Contacts up to date?';

/**
 * Body copy: Mac-only; Dunbar updates only the fields the user edits here, on the
 * matching card; and they can change this later in Settings.
 */
export const CONTACTS_WRITEBACK_PROMPT_BODY =
  'Dunbar can keep the matching card in your Mac’s Contacts up to date with the name, phone, ' +
  'email, and address you edit here — nothing else, and only on this Mac. You can change this ' +
  'any time in Settings.';

/** Primary action: turn on write-back (and grant Contacts permission). */
export const CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL = 'Enable';
/** Secondary action: dismiss just this instance (prompt can return on a later edit). */
export const CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL = 'Not now';
/** Tertiary action: never ask again — the ONLY action that sets the permanent seen flag. */
export const CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL = 'Don’t ask again';
