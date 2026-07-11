import { Platform } from 'react-native';

/**
 * Public invite link. This is the current TestFlight public beta link.
 * TODO: swap for the App Store URL at launch.
 */
export const INVITE_URL = 'https://testflight.apple.com/join/URJj1Fem';

/** Subject line used for an email invite. */
export const INVITE_SUBJECT = "Thought of you — a little app that's helped me stay in touch";

/**
 * A sincere, first-person invite note. `link` is the referral-tagged invite URL
 * (see {@link buildInviteUrl}).
 */
export function inviteMessage(link: string): string {
  return `I've been using Dunbar to stay close to the people who matter to me — it gently reminds me to reach out so friendships don't drift. Thought of you. Here's the app: ${link}`;
}

/**
 * Append the sender's anonymous id as a `ref` query param so invite links can
 * later be attributed to who shared them.
 *
 * NOTE: this only *tags* the link. Redeeming `ref` for true "a friend joined"
 * attribution requires a future backend that records installs/opens against the
 * ref — the app can't observe the invitee installing on its own.
 */
export function buildInviteUrl(ref: string): string {
  return `${INVITE_URL}?ref=${encodeURIComponent(ref)}`;
}

/**
 * Build a prefilled `sms:` URL. iOS separates the body from the number with `&`,
 * Android with `?` — matching the platform-correct behavior the reach-out flow
 * relies on.
 */
export function buildSmsUrl(phone: string, body: string): string {
  const separator = Platform.OS === 'ios' ? '&' : '?';
  return `sms:${phone.trim()}${separator}body=${encodeURIComponent(body)}`;
}

/** Build a prefilled `mailto:` URL with an encoded subject + body. */
export function buildMailtoUrl(email: string, subject: string, body: string): string {
  return `mailto:${email.trim()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
