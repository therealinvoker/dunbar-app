import { Platform } from 'react-native';

/**
 * Re-export the pure invite copy so existing importers of `@/lib/invite` keep
 * working unchanged. The strings live in the platform-free `invite-copy` module
 * (no `react-native` import) so they can also be bundled at build time by the
 * iMessage-starters generator.
 */
export { INVITE_URL, INVITE_SUBJECT, inviteMessage, buildInviteUrl } from '@/lib/invite-copy';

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
