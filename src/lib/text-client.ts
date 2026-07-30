import { Linking } from 'react-native';

import { toE164 } from '@/lib/format';
import { buildSmsUrl } from '@/lib/invite';

/**
 * The per-friend "Text via …" channels. The string values match the
 * ConversationSection source keys and the {@link BrandLogo} marks
 * (`messages` → `imessage`, `whatsapp` → `whatsapp`), so the stored choice, the
 * conversation badges, and the chooser glyphs never drift.
 */
export type TextChannel = 'messages' | 'whatsapp';

/**
 * Digits-only phone for the WhatsApp deep link. WhatsApp keys chats on the full
 * international number, so we canonicalize to E.164 FIRST (`toE164`, which keeps
 * the country code — unlike `phoneKey`, which drops it to the last 10) and then
 * strip every non-digit. An empty string means we had nothing usable.
 */
export function whatsappDigits(phone: string): string {
  return toE164(phone).replace(/\D/g, '');
}

/** Build the WhatsApp app deep link (`whatsapp://send`) for a number + optional body. */
export function buildWhatsAppUrl(phone: string, body?: string): string {
  const digits = whatsappDigits(phone);
  const text = body ? `&text=${encodeURIComponent(body)}` : '';
  return `whatsapp://send?phone=${digits}${text}`;
}

/**
 * Build the `https://wa.me/…` fallback, which opens in the browser (or the
 * WhatsApp app if the OS routes the universal link) when the custom scheme
 * can't be handled.
 */
export function buildWaMeUrl(phone: string, body?: string): string {
  const digits = whatsappDigits(phone);
  const text = body ? `?text=${encodeURIComponent(body)}` : '';
  return `https://wa.me/${digits}${text}`;
}

/**
 * Launch a text to `phone` through the chosen `channel`, optionally prefilled
 * with `body`. Returns whether a hand-off was launched, so the caller can log a
 * touchpoint only on a real launch (mirroring the reach-out / email paths).
 *
 * We deliberately do NOT gate on `Linking.canOpenURL`: WhatsApp's `whatsapp://`
 * scheme isn't declared in `LSApplicationQueriesSchemes` (declaring it is a
 * native rebuild we avoid — same policy as the email clients, see
 * `email-client.ts`), so `canOpenURL` would report `false` for it. Instead we
 * open with `Linking.openURL` and, if WhatsApp rejects (not installed / scheme
 * unhandled), fall back to the `https://wa.me/…` universal link so a text always
 * has somewhere to go.
 */
export async function openText(
  channel: TextChannel,
  phone: string,
  body?: string,
): Promise<boolean> {
  if (channel === 'whatsapp') {
    const opened = await Linking.openURL(buildWhatsAppUrl(phone, body))
      .then(() => true)
      .catch(() => false);
    if (opened) return true;
    return Linking.openURL(buildWaMeUrl(phone, body))
      .then(() => true)
      .catch(() => false);
  }
  // Messages / SMS: the standard `sms:` hand-off, prefilled when a body is given.
  const url = body ? buildSmsUrl(phone, body) : `sms:${phone}`;
  return Linking.openURL(url)
    .then(() => true)
    .catch(() => false);
}
