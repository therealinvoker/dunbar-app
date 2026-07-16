import { personalize } from '@/lib/broadcast';

/**
 * The default body an individual reach-out compose opens with — the standard
 * "just thinking of you" note a plain Text/Email reach-out stands in for. Uses
 * the shared `{firstname}` token so it personalizes exactly like every other
 * reach-out / broadcast surface.
 */
export const DEFAULT_REACH_OUT_TEMPLATE = 'Hi {firstname}, thinking of you…';

/**
 * The default reach-out body for a specific person: the standard template with
 * `{firstname}` resolved to their first name (falling back to "there" when the
 * name has no usable token, so it never reads "Hi ,"). Pre-filled into the
 * single-recipient compose sheet; the user can edit or replace it.
 */
export function defaultReachOutMessage(name: string): string {
  return personalize(DEFAULT_REACH_OUT_TEMPLATE, name);
}
