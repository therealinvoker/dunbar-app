/**
 * Pure model for the one-time "information assistant" explanation shown the
 * first time a user opens any Assistant (info-request) entry point. No I/O and
 * no React — just the persistence key, the "should we still show it" predicate,
 * and the shared copy — so the sheet/card stay thin and this is unit-testable.
 *
 * The same body copy backs both the first-run intro sheet (see
 * `@/hooks/use-assistant`) and the Today "Get started" card, so every surface
 * explains the feature identically.
 */

/**
 * Settings key: one-time flag marking the Assistant intro as seen ('1').
 * Persisted the SAME way as the other first-run hints (`getSettingSync` /
 * `setSetting`), so the explanation shows only on the user's first Assistant
 * open. A cleared value ('0', e.g. a future "replay tips" reset) re-arms it.
 */
export const ASSISTANT_INTRO_FLAG_KEY = 'assistant_intro_seen';

/** Title for the intro sheet / Today card. */
export const ASSISTANT_INTRO_TITLE = "Let Dunbar's assistant fill in the gaps";

/**
 * Body copy explaining the feature: the assistant reaches out to friends by
 * text or email with a secure link they can use to share missing details, and
 * Dunbar updates their contact automatically once they reply. Reused verbatim
 * by the first-run sheet and the Today card so the explanation is identical.
 */
export const ASSISTANT_INTRO_BODY =
  "Dunbar's assistant reaches out to friends by text or email — signed from you — " +
  'with a secure link where they can share a missing birthday, address, email or ' +
  'phone number. When they reply, Dunbar updates their contact for you automatically.';

/**
 * Whether the first-run intro should still show. It shows only until the
 * one-time flag is set; `flag` is the raw stored setting string (or undefined
 * when unset). A cleared value ('0') re-arms it, mirroring the other first-run
 * hints (`shouldShowWhereSliderHint`, `shouldRunCirclesTour`).
 */
export function shouldShowAssistantIntro(flag: string | undefined): boolean {
  return flag !== '1';
}
