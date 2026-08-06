import { Linking } from 'react-native';

import { getSettingSync, setSetting } from '@/data/repository';
import { bumpVersion } from '@/data/store';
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
 * The GLOBAL default a text send opens, chosen once in Settings and applied to
 * every SINGLE-FRIEND send that has no per-friend override. `'messages'` /
 * `'whatsapp'` route straight to that app; `'ask'` (and an unset/absent value)
 * fall back to the one-time popup picker ({@link TextClientPicker}), preserving
 * today's "ask on first send" behavior for a fresh install. A per-friend
 * `preferredTextChannel` always WINS over this default (see
 * {@link resolveTextChannelWithDefault}).
 */
export type DefaultTextChannel = TextChannel | 'ask';

/**
 * Settings key holding the user's chosen global messaging app (a
 * {@link DefaultTextChannel}). Absent ⇒ "not yet chosen", which resolves to the
 * popup picker — identical to an explicit `'ask'`. Kept here (not in
 * repository.ts) to match the app's pattern of co-locating a setting key with
 * the feature that owns it, mirroring {@link EMAIL_CLIENT_SETTING_KEY}.
 *
 * This is a NORMAL SYNCED setting (NOT device-local): it is explicit user data
 * set by a tap, so it belongs in the sync body — exactly like
 * `preferred_email_client`. It is deliberately absent from
 * `DEVICE_LOCAL_SETTING_KEYS`; `setSetting`'s identical-value guard already
 * keeps re-asserting the same value from churning the sync digest gate.
 */
export const DEFAULT_TEXT_CHANNEL_SETTING_KEY = 'default_text_channel';

const DEFAULT_TEXT_CHANNELS = new Set<DefaultTextChannel>(['messages', 'whatsapp', 'ask']);

/** Narrow a stored/raw string to a valid {@link DefaultTextChannel}, else undefined. */
export function parseDefaultTextChannel(
  value: string | undefined | null,
): DefaultTextChannel | undefined {
  return value != null && DEFAULT_TEXT_CHANNELS.has(value as DefaultTextChannel)
    ? (value as DefaultTextChannel)
    : undefined;
}

/**
 * PURE precedence resolver for a SINGLE-FRIEND text send. Decides which app to
 * open given the friend and the global default:
 *
 *  1. No phone → `'messages'` (WhatsApp keys chats on a number; a phone-less
 *     friend is reachable only through Apple Messages, e.g. via their email).
 *  2. A per-friend `preferredTextChannel` → return it — the override always WINS.
 *  3. Otherwise a global default of `'messages'` / `'whatsapp'` → return it.
 *  4. Otherwise (`'ask'` or unset) → `null`, signalling the caller to open the
 *     popup picker ({@link TextClientPicker}).
 *
 * Kept free of I/O so both the reactive (`useSetting`) and synchronous
 * (`getDefaultTextChannelSync`) call sites can feed it the current default.
 */
export function resolveTextChannelWithDefault(
  person: { phone?: string; preferredTextChannel?: TextChannel } | null | undefined,
  globalDefault: DefaultTextChannel | undefined,
): TextChannel | null {
  if (!person?.phone) return 'messages';
  if (person.preferredTextChannel) return person.preferredTextChannel;
  if (globalDefault === 'messages' || globalDefault === 'whatsapp') return globalDefault;
  return null;
}

/**
 * Synchronous read of the global default — used on the send path so the choice
 * can't go stale between the members of a batch send (a closed-over reactive
 * value would still read the old default for later members). Mirrors
 * {@link getPreferredEmailClientSync}.
 */
export function getDefaultTextChannelSync(): DefaultTextChannel | undefined {
  return parseDefaultTextChannel(getSettingSync(DEFAULT_TEXT_CHANNEL_SETTING_KEY));
}

/** Persist the global default and nudge reactive readers (Settings row, seeds). */
export async function setDefaultTextChannel(channel: DefaultTextChannel): Promise<void> {
  await setSetting(DEFAULT_TEXT_CHANNEL_SETTING_KEY, channel);
  bumpVersion();
}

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
