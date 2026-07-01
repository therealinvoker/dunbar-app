import { personNameParts } from '@/lib/format';

/**
 * How the user wants to reach a whole circle. iOS can't silently bulk-send, so
 * "Message all" cycles one native composer per person; the mode decides which
 * composer each member gets:
 *  - `text`  → Messages sheet (needs a phone)
 *  - `email` → Mail composer (needs an email)
 *  - `both`  → prefer a text, fall back to email (email as a safety net for the
 *              members we can't text) — needs a phone OR an email.
 */
export type SendMode = 'text' | 'email' | 'both';

/**
 * The concrete composer a single member resolves to. A subset of the
 * repository's `Channel` union, so a resolved value can be handed straight to
 * `addTouchpoint` for logging.
 */
export type BroadcastChannel = 'text' | 'email';

/** The minimal contact shape the broadcast logic needs — decoupled from `Person`. */
export type BroadcastRecipient = {
  name: string;
  phone?: string;
  email?: string;
};

/** Fallback given name when a contact has no clean first-name token. */
export const FALLBACK_FIRST_NAME = 'there';

/** The literal token the compose box inserts and personalization replaces. */
export const FIRST_NAME_TOKEN = '{firstname}';

/**
 * Resolve which composer (if any) a member gets for the chosen mode. Returns
 * `null` when the member can't be reached on that mode — the caller skips them.
 *
 * `both` prefers text (the app's default channel) and only falls to email when
 * there's no phone, so a member is never double-messaged in one run.
 */
export function resolveChannel(recipient: BroadcastRecipient, mode: SendMode): BroadcastChannel | null {
  const hasPhone = !!recipient.phone;
  const hasEmail = !!recipient.email;
  switch (mode) {
    case 'text':
      return hasPhone ? 'text' : null;
    case 'email':
      return hasEmail ? 'email' : null;
    case 'both':
      return hasPhone ? 'text' : hasEmail ? 'email' : null;
  }
}

/**
 * A member's first name for personalization: the first token of the cleaned
 * name (so "Finnegan, Tara @ Vancouver" → "Tara"). Falls back to "there" when
 * cleaning leaves nothing usable, so a greeting never reads "Hi ,".
 */
export function firstNameOf(name: string): string {
  const parts = personNameParts(name);
  return parts[0] ?? FALLBACK_FIRST_NAME;
}

/**
 * Replace every `{firstname}` token in a message with the member's first name.
 * Case-insensitive on the token (so "{FirstName}" also matches) but otherwise a
 * simple literal swap — no other placeholders are supported, keeping the mental
 * model dead simple for the user.
 */
export function personalize(template: string, name: string): string {
  return template.replace(/\{firstname\}/gi, firstNameOf(name));
}

/** Per-mode tally of who is reachable, for the live recipient summary. */
export type ReachSummary = {
  /** members who will get a text in this mode */
  text: number;
  /** members who will get an email in this mode */
  email: number;
  /** members with no usable contact detail for this mode */
  skipped: number;
  /** text + email — the number of members who will actually receive something */
  reachable: number;
};

/**
 * Bucket a circle's members by the composer they'd get in the chosen mode. Drives
 * the live "18 will get a text, 3 email, 4 skipped" summary and the Start gate
 * (`reachable === 0` disables Start). Pure over the same inputs as the runner, so
 * the preview can never disagree with what the cycle actually does.
 */
export function summarizeReach(recipients: readonly BroadcastRecipient[], mode: SendMode): ReachSummary {
  let text = 0;
  let email = 0;
  let skipped = 0;
  for (const r of recipients) {
    const channel = resolveChannel(r, mode);
    if (channel === 'text') text += 1;
    else if (channel === 'email') email += 1;
    else skipped += 1;
  }
  return { text, email, skipped, reachable: text + email };
}

/**
 * Human summary of a reach tally for the chosen mode, e.g.
 * "18 will get a text, 3 email, 4 skipped (no contact info)". Only mentions the
 * channels that apply to the mode so a text-only run doesn't read "0 email".
 */
export function describeReach(summary: ReachSummary, mode: SendMode): string {
  const parts: string[] = [];
  if (mode !== 'email') parts.push(`${summary.text} will get a text`);
  if (mode !== 'text') parts.push(`${summary.email} email`);
  parts.push(`${summary.skipped} skipped (no contact info)`);
  return parts.join(', ');
}
