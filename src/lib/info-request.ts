import * as Crypto from 'expo-crypto';

import type { InfoField } from '@/data/types';
import { FIRST_NAME_TOKEN, firstNameOf } from '@/lib/broadcast';
import { FRIEND_UPDATE_BASE_URL } from '@/lib/config';
import { DAY_MS } from '@/lib/rhythm';

/**
 * How long a minted friend-update link stays valid. ~60 days is long enough for
 * a friend to get around to it without leaving stale requests open forever.
 */
export const INFO_REQUEST_TTL_MS = 60 * DAY_MS;

/** Base62 alphabet — URL-safe with no separators to escape. */
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Generate a URL-safe, single-use token for a friend-update link. Prefers
 * `expo-crypto` for cryptographically-strong randomness; if that's unavailable
 * for any reason it falls back to `Math.random`, so token generation never
 * throws or blocks the send flow. `byteLength` bytes → `byteLength` base62
 * chars (default 24, comfortably above the ~22-char target).
 */
export function generateFriendUpdateToken(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  try {
    if (typeof Crypto.getRandomValues === 'function') {
      Crypto.getRandomValues(bytes);
    } else if (typeof Crypto.getRandomBytes === 'function') {
      bytes.set(Crypto.getRandomBytes(byteLength));
    } else {
      throw new Error('no crypto');
    }
  } catch {
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += BASE62[bytes[i] % 62];
  }
  return out;
}

/** The public friend-update link a friend opens to fill in the requested fields. */
export function buildFriendUpdateUrl(token: string): string {
  return `${FRIEND_UPDATE_BASE_URL}/friend-update/${token}`;
}

/**
 * The URL path segment the responder screen lives under, mirrored by the public
 * web link (`/friend-update/<token>`) so a universal link maps straight to the
 * in-app route.
 */
export const FRIEND_UPDATE_PATH_PREFIX = 'friend-update';

/** Token shape the backend accepts — base62-ish, 16–256 chars (see the Worker). */
const FRIEND_UPDATE_TOKEN_RE = /^[A-Za-z0-9_-]{16,256}$/;

/**
 * PURE: extract a friend-update token from an incoming deep-link / universal-link
 * path. Handles the universal link (`https://thedunbar.app/friend-update/<token>`),
 * the custom-scheme equivalents (`dunbarapp://friend-update/<token>`,
 * `dunbar://friend-update/<token>`), and a bare in-app path
 * (`/friend-update/<token>`), tolerating a trailing slash, query string, or hash.
 * Returns the token when the path is a friend-update link AND the token matches
 * the backend's shape, else `null` — so `+native-intent` can route a real link to
 * the responder screen without mis-catching unrelated deep links.
 */
export function parseFriendUpdateToken(path: string): string | null {
  if (typeof path !== 'string' || !path) return null;
  // Strip a scheme prefix (`https://`, `dunbarapp://`, …) and any query/hash,
  // then walk the `/`-separated segments. A universal link keeps its host
  // (`thedunbar.app`) as the first segment — harmless, since it never equals the
  // `friend-update` marker we look for — and the custom-scheme + bare-path forms
  // have no host, so a single segment scan handles all three shapes.
  const withoutScheme = path.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const segments = withoutScheme
    .split(/[?#]/)[0]
    .split('/')
    .filter(Boolean);
  const idx = segments.indexOf(FRIEND_UPDATE_PATH_PREFIX);
  if (idx === -1) return null;
  const token = segments[idx + 1];
  if (!token) return null;
  return FRIEND_UPDATE_TOKEN_RE.test(token) ? token : null;
}

/** Human-readable label for a requested field, used inside the message body. */
export const FIELD_LABELS: Record<InfoField, string> = {
  mailing_address: 'mailing address',
  birthday: 'birthday',
  email: 'email address',
  phone: 'phone number',
};

/** Short label for a field chip / status line (Title Case for UI). */
export const FIELD_CHIP_LABELS: Record<InfoField, string> = {
  mailing_address: 'Mailing address',
  birthday: 'Birthday',
  email: 'Email',
  phone: 'Phone',
};

/**
 * The canonical field order for chips, message bodies, and preset parsing, so
 * every surface presents the requestable fields consistently regardless of the
 * order a caller supplies them in.
 */
export const INFO_FIELD_ORDER: InfoField[] = ['mailing_address', 'birthday', 'email', 'phone'];

/**
 * Parse a comma-separated `presetFields` route param (e.g. `"birthday"` or
 * `"phone,email"`) into a validated, de-duplicated, canonically-ordered
 * `InfoField[]`. Unknown tokens are dropped and anything non-string yields an
 * empty list, so a focused entry point can pass its intent through the router
 * without the receiving screen having to trust the raw string.
 */
export function parsePresetFields(raw: string | string[] | undefined): InfoField[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const wanted = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
  return INFO_FIELD_ORDER.filter((f) => wanted.has(f));
}

/**
 * Parse the boolean `lockFields` route param that decides how a seeded
 * `presetFields` selection behaves in the request composer:
 *  - falsy → the preset fields are merely PRE-SELECTED in the full, editable
 *    picker (the friend-details flow can still toggle the other fields on/off).
 *  - truthy → the picker LOCKS to the preset field(s) as a read-only
 *    "Requesting" summary (the Add-phone/email prompt asks for that one field).
 * Accepts `'1'` / `'true'` (case-insensitive) as true; anything else — including
 * `undefined` or an array — is false, so the default is the editable picker.
 */
export function parseLockParam(raw: string | string[] | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true';
}

/**
 * The minimal person shape the "already have this on file?" check needs —
 * decoupled from the full `Person` so it stays pure and trivially testable.
 */
export type InfoFieldSource = {
  email?: string | null;
  phone?: string | null;
  mailingAddress?: string | null;
  birthday?: unknown;
};

/**
 * Whether a person ALREADY has the given requested field on file. Used to skip
 * asking for details we already know. "Has" per field:
 *  - `email` / `phone` / `mailing_address` → a non-empty string
 *  - `birthday` → any present (non-null) value
 */
export function hasInfoField(person: InfoFieldSource, field: InfoField): boolean {
  switch (field) {
    case 'email':
      return !!person.email && person.email.trim().length > 0;
    case 'phone':
      return !!person.phone && person.phone.trim().length > 0;
    case 'mailing_address':
      return !!person.mailingAddress && person.mailingAddress.trim().length > 0;
    case 'birthday':
      return person.birthday != null;
  }
}

/**
 * Whether a person is MISSING at least one of the requested fields — i.e. worth
 * asking. Drives the candidate pool + reach count so people who already have
 * every requested field on file are dropped from both the summary and the send
 * loop. With no requested fields there is nothing to ask, so this is `false`.
 */
export function isMissingAnyField(person: InfoFieldSource, fields: InfoField[]): boolean {
  return fields.some((field) => !hasInfoField(person, field));
}

/**
 * Natural-language join of the requested fields, using their human labels:
 * one → "birthday"; two → "birthday and mailing address"; three+ → an
 * Oxford-comma list ("birthday, mailing address, and email address").
 */
export function fieldList(fields: InfoField[]): string {
  const labels = fields.map((f) => FIELD_LABELS[f]);
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`;
}

/**
 * Build the outreach message. The user's display name (`userName`), the
 * requested `fields`, and the friend-update `link` are baked in here; the
 * `{firstname}` token is left in place so the per-member send loop can
 * `personalize()` it with each friend's first name (mirroring the broadcast
 * flow). A sincere, first-person-assistant note laid out as four short
 * paragraphs (blank-line separated) with the link on its own line, so it reads
 * cleanly in both a text thread and an email body.
 *
 * The opening keeps the user's FULL display name in the possessive ("this is
 * {userName}'s assistant Dunbar."); every later mention uses just their first
 * name (via the shared `firstNameOf`) so the note doesn't repeat the surname.
 * An empty/whitespace `userName` keeps the prior behavior of interpolating the
 * (empty) name verbatim rather than the `firstNameOf` "there" fallback.
 *
 * TEXT-BACK VARIANT (`allowTextBack`): when the desktop can read the friend's
 * reply from Messages and auto-import it (Path 2), the invitation offers BOTH a
 * plain text reply AND the link. The distinctive "assistant Dunbar" +
 * "asked me to reach out…" signatures are preserved verbatim in both variants,
 * so `dunbarOutreach.isDunbarOutreach` still filters our own outgoing message
 * out of the on-device miner (its co-located test stays green).
 */
export function buildInfoRequestMessage(opts: {
  userName: string;
  fields: InfoField[];
  link: string;
  /** Invite a plain text reply in addition to the link (desktop text-back path). */
  allowTextBack?: boolean;
}): string {
  const { userName, fields, link, allowTextBack = false } = opts;
  const list = fieldList(fields);
  const firstName = userName.trim() ? firstNameOf(userName) : userName;
  const invite = allowTextBack
    ? `If you'd be so kind, you can just reply to this message with the info — or enter it here:\n${link}\n\n`
    : `If you'd be so kind, you can enter it here:\n${link}\n\n`;
  return (
    `Hi ${FIRST_NAME_TOKEN}, this is ${userName}'s assistant Dunbar.\n\n` +
    `${firstName} asked me to reach out so I can help them keep in better touch with you. ` +
    `They were hoping to get your ${list}.\n\n` +
    invite +
    `Thank you, on behalf of ${firstName}.`
  );
}

/** Email subject for an emailed info request. */
export function infoRequestSubject(userName: string): string {
  return `${userName} would love to stay in touch`;
}
