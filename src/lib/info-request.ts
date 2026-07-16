import * as Crypto from 'expo-crypto';

import type { InfoField } from '@/data/types';
import { FIRST_NAME_TOKEN } from '@/lib/broadcast';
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
 * flow). Kept as one sincere, first-person-assistant note.
 */
export function buildInfoRequestMessage(opts: {
  userName: string;
  fields: InfoField[];
  link: string;
}): string {
  const { userName, fields, link } = opts;
  const list = fieldList(fields);
  return (
    `Hi ${FIRST_NAME_TOKEN}, this is ${userName}'s assistant Dunbar. ${userName} asked me to ` +
    `reach out so I can help them keep in better touch with you. They were hoping to get your ` +
    `${list} — if you'd be so kind, you can enter it here: ${link}, or just reply to this ` +
    `message and we'll update it on our side. Thank you, on behalf of ${userName}.`
  );
}

/** Email subject for an emailed info request. */
export function infoRequestSubject(userName: string): string {
  return `${userName} would love to stay in touch`;
}
