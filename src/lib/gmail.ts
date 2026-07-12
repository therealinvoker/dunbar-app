import { type EmailCorrespondent, importEmailFrequency } from '@/data/repository';
import { fetchWithTimeout } from '@/lib/fetch-timeout';

/** iOS OAuth client (native clients carry no secret — safe to ship). */
export const GOOGLE_IOS_CLIENT_ID =
  '532659159168-s1261p3t7ru929oa4j61lipau7te3nf6.apps.googleusercontent.com';

/** Reversed client id — the iOS URL scheme Google redirects back to. */
export const GOOGLE_REVERSED_CLIENT_ID =
  'com.googleusercontent.apps.532659159168-s1261p3t7ru929oa4j61lipau7te3nf6';

/** Header-only access. Never reads message bodies. */
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.metadata'];

/** Read-only Google Calendar, for users who don't sync gcal to their phone. */
export const GOOGLE_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'];

/** Everything we request in the single Google sign-in (mail + calendar). */
export const GOOGLE_SCOPES = [...GMAIL_SCOPES, ...GOOGLE_CALENDAR_SCOPES];

/**
 * A Google OAuth iOS client + the exact scope set it requests. We keep Mail and
 * Calendar as *separate* clients so each consent screen asks for only what that
 * feature needs (Mail → gmail.metadata; Calendar → calendar.readonly).
 */
export type GoogleClient = {
  clientId: string;
  /** Reversed client id — the iOS URL scheme Google redirects back to. */
  reversedClientId: string;
  scopes: string[];
};

/** Mail connector — requests header-only Gmail access. */
export const GOOGLE_MAIL_CLIENT: GoogleClient = {
  clientId: GOOGLE_IOS_CLIENT_ID,
  reversedClientId: GOOGLE_REVERSED_CLIENT_ID,
  scopes: GMAIL_SCOPES,
};

/**
 * Calendar connector — requests read-only Calendar access only.
 *
 * TODO: create a dedicated "Dunbar Calendar" iOS OAuth client in Google Cloud
 * Console (authorized for calendar.readonly only) and paste its id + reversed id
 * below, then add the reversed id to ios.infoPlist.CFBundleURLTypes in app.json.
 * Until then we reuse the existing client (which already has both scopes
 * registered) but request *only* the calendar scope, so the consent screen still
 * shows calendar access alone and no app.json change is needed yet.
 */
export const GOOGLE_CALENDAR_CLIENT: GoogleClient = {
  clientId: GOOGLE_IOS_CLIENT_ID,
  reversedClientId: GOOGLE_REVERSED_CLIENT_ID,
  scopes: GOOGLE_CALENDAR_SCOPES,
};

export const GOOGLE_DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
// gmail.metadata caps us to headers; we sample the most recent messages rather
// than the entire mailbox to keep the scan fast and within quota.
const MAX_MESSAGES = 2000;
const PAGE = 100;
const CONCURRENCY = 12;

type Json = Record<string, any>;

async function authedGet(url: string, token: string): Promise<Json> {
  const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Gmail API ${res.status}`);
  return (await res.json()) as Json;
}

async function getProfileEmail(token: string): Promise<string> {
  const data = await authedGet(`${API}/profile`, token);
  return String(data.emailAddress ?? '').toLowerCase();
}

async function listMessageIds(token: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  // Note: gmail.metadata forbids the `q` search parameter, so we page raw.
  while (ids.length < MAX_MESSAGES) {
    const url = `${API}/messages?maxResults=${PAGE}${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const data = await authedGet(url, token);
    for (const m of (data.messages as Json[]) ?? []) ids.push(String(m.id));
    pageToken = data.nextPageToken as string | undefined;
    if (!pageToken) break;
  }
  return ids.slice(0, MAX_MESSAGES);
}

const ADDR = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i;

/** Parse an RFC-5322 address list ("Jane <j@x.com>, Bob <b@y.com>"). */
function parseAddresses(headerValue: string): { email: string; name?: string }[] {
  const parts = headerValue.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const out: { email: string; name?: string }[] = [];
  for (const raw of parts) {
    const m = raw.match(ADDR);
    if (!m) continue;
    const email = m[1].toLowerCase();
    let name: string | undefined = raw.replace(/<[^>]*>/, '').replace(/["']/g, '').trim();
    if (!name || name.toLowerCase() === email) name = undefined;
    out.push({ email, name });
  }
  return out;
}

export type GmailProgress = (fraction: number) => void;

async function fetchTopCorrespondents(
  token: string,
  self: string,
  onProgress?: GmailProgress,
): Promise<EmailCorrespondent[]> {
  const ids = await listMessageIds(token);
  const counts = new Map<string, { count: number; name?: string }>();

  let done = 0;
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    const chunk = ids.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map((id) =>
        authedGet(
          `${API}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc`,
          token,
        ).catch(() => null),
      ),
    );
    for (const msg of results) {
      const headers = (msg?.payload?.headers as Json[]) ?? [];
      for (const h of headers) {
        const name = String(h.name).toLowerCase();
        if (name !== 'from' && name !== 'to' && name !== 'cc') continue;
        for (const a of parseAddresses(String(h.value ?? ''))) {
          if (a.email === self) continue;
          const cur = counts.get(a.email) ?? { count: 0, name: undefined };
          cur.count += 1;
          if (!cur.name && a.name) cur.name = a.name;
          counts.set(a.email, cur);
        }
      }
    }
    done += chunk.length;
    onProgress?.(ids.length ? done / ids.length : 1);
  }

  return [...counts.entries()]
    .map(([email, v]) => ({ email, name: v.name, count: v.count }))
    .sort((a, b) => b.count - a.count);
}

export type GmailImportResult = {
  account: string;
  created: number;
  promoted: number;
};

/** Scan recent mail headers, rank correspondents, and fold them into circles. */
export async function importGmail(
  token: string,
  onProgress?: GmailProgress,
): Promise<GmailImportResult> {
  const account = await getProfileEmail(token);
  const correspondents = await fetchTopCorrespondents(token, account, onProgress);
  const { created, promoted } = await importEmailFrequency(correspondents);
  return { account, created, promoted };
}
