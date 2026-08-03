/**
 * Background auto-sync for connected Google Calendar accounts.
 *
 * The connect flow captures a per-account refresh token (see `calendar-tokens`).
 * This service turns those tokens into fresh access tokens and re-runs the
 * existing `importGoogleCalendar` pull for EVERY connected account, so newly
 * created events — and the events of a newly connected second account — reach
 * `Where` automatically, without the user tapping Manage → Refresh.
 *
 * It is deliberately cheap to call repeatedly: a min-interval gate throttles
 * runs, a module-level flag prevents overlap, and each per-account pull uses a
 * narrow forward window (only the tail of history) after the first full connect.
 * The idempotent dedupe + `bumpVersion` inside `recordCalendarMeetings` handle
 * the overlap and the reactive `Where` refresh.
 */
import { refreshAsync } from 'expo-auth-session';

import { CAL_CONNECTED_SETTING_KEY, getSetting, setSetting } from '@/data/repository';
import { parseCalendarAccounts } from '@/lib/calendar-accounts';
import { deleteCalendarRefreshToken, getCalendarRefreshToken } from '@/lib/calendar-tokens';
import { importGoogleCalendar } from '@/lib/google-calendar';
import { GOOGLE_CALENDAR_CLIENT, GOOGLE_DISCOVERY } from '@/lib/google-oauth';

/** Last time an auto-sync ran (epoch ms), so the interval gate can throttle. */
const KEY_GOOGLE_SYNCED_AT = 'cal_google_synced_at';
/**
 * Accounts whose refresh token was rejected — surfaced so the UI can re-auth.
 * Exported so a reactive `useSetting(CAL_GOOGLE_REAUTH_SETTING_KEY)` can drive the
 * reconnect banner + the Connections row without re-reading it imperatively.
 */
export const CAL_GOOGLE_REAUTH_SETTING_KEY = 'cal_google_reauth_needed';

/** Don't re-sync more often than this from foreground triggers (focus/launch). */
export const MIN_SYNC_INTERVAL_MS = 10 * 60 * 1000;
/**
 * How far back a periodic auto-sync re-scans. The full history was captured at
 * connect; here we only need the recent tail (new events + edits), so keep it
 * cheap. Wide enough to comfortably catch an event created "today"/this week
 * even if a couple of scheduled syncs were missed.
 */
const INCREMENTAL_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

/** Result of one account's sync attempt. */
type AccountOutcome = 'synced' | 'skipped' | 'revoked' | 'error';

export type GoogleSyncSummary = {
  /** Whether the whole run was skipped (and why) rather than syncing accounts. */
  ran: boolean;
  reason?: 'busy' | 'throttled' | 'no-accounts';
  synced: number;
  revoked: number;
  errored: number;
  /** Emails whose refresh token was rejected this run (need re-auth). */
  reauthEmails: string[];
};

// One run at a time. A focus trigger and a background wake can fire close
// together; the loser returns a `busy` summary instead of doubling the API load.
let running = false;

function isInvalidGrant(err: unknown): boolean {
  // expo-auth-session surfaces Google's 400 invalid_grant (revoked/expired
  // refresh token) via an error whose message/code carries the string. Treat
  // anything else (network, 5xx, timeout) as transient — do NOT drop the token.
  const text = String(
    (err as { code?: string; message?: string } | null)?.code ??
      (err as { message?: string } | null)?.message ??
      err ??
      '',
  ).toLowerCase();
  return text.includes('invalid_grant');
}

/**
 * Mint a fresh access token from a stored refresh token. Returns the token on
 * success; `'revoked'` when Google rejects the refresh token (the caller should
 * forget it and prompt re-auth); `null` for a transient failure (offline, 5xx)
 * that should simply be retried next run.
 */
async function refreshAccessToken(refreshToken: string): Promise<string | 'revoked' | null> {
  try {
    const res = await refreshAsync(
      {
        clientId: GOOGLE_CALENDAR_CLIENT.clientId,
        refreshToken,
        scopes: GOOGLE_CALENDAR_CLIENT.scopes,
      },
      GOOGLE_DISCOVERY,
    );
    return res.accessToken || null;
  } catch (err) {
    return isInvalidGrant(err) ? 'revoked' : null;
  }
}

/** Sync one connected account. Never throws. */
async function syncGoogleAccount(email: string, sinceMs: number): Promise<AccountOutcome> {
  const refreshToken = await getCalendarRefreshToken(email);
  // No stored token — e.g. an account connected before offline access existed,
  // or the legacy anonymous marker. Nothing to do until the user reconnects.
  if (!refreshToken) return 'skipped';

  const accessToken = await refreshAccessToken(refreshToken);
  if (accessToken === 'revoked') {
    // Forget the dead token so we stop retrying it; the account is flagged for
    // re-auth by the caller. Keeps the connector listed (its meetings persist).
    await deleteCalendarRefreshToken(email);
    return 'revoked';
  }
  if (!accessToken) return 'error';

  try {
    await importGoogleCalendar(accessToken, undefined, { sinceMs });
    return 'synced';
  } catch {
    return 'error';
  }
}

/**
 * Sync every connected Google account. Throttled by `MIN_SYNC_INTERVAL_MS`
 * unless `force` is set. Safe to call from anywhere (focus, launch, background)
 * — concurrent calls collapse to one run.
 */
export async function syncGoogleCalendars(opts?: { force?: boolean }): Promise<GoogleSyncSummary> {
  const empty: GoogleSyncSummary = { ran: false, synced: 0, revoked: 0, errored: 0, reauthEmails: [] };

  if (running) return { ...empty, reason: 'busy' };

  const now = Date.now();
  if (!opts?.force) {
    const lastStr = await getSetting(KEY_GOOGLE_SYNCED_AT);
    const last = lastStr ? Number(lastStr) : 0;
    if (last && now - last < MIN_SYNC_INTERVAL_MS) return { ...empty, reason: 'throttled' };
  }

  const accounts = parseCalendarAccounts(await getSetting(CAL_CONNECTED_SETTING_KEY));
  const emails = accounts.map((a) => a.email).filter((e): e is string => !!e);
  if (emails.length === 0) return { ...empty, reason: 'no-accounts' };

  running = true;
  const summary: GoogleSyncSummary = { ran: true, synced: 0, revoked: 0, errored: 0, reauthEmails: [] };
  const sinceMs = now - INCREMENTAL_LOOKBACK_MS;
  try {
    for (const email of emails) {
      const outcome = await syncGoogleAccount(email, sinceMs);
      if (outcome === 'synced') summary.synced += 1;
      else if (outcome === 'revoked') {
        summary.revoked += 1;
        summary.reauthEmails.push(email);
      } else if (outcome === 'error') summary.errored += 1;
    }
    // Record the attempt so the interval gate throttles the next foreground
    // trigger even if some accounts errored (a transient failure retries after
    // the interval, not on every screen focus).
    await setSetting(KEY_GOOGLE_SYNCED_AT, String(now));
    if (summary.reauthEmails.length > 0) {
      // Merge with any previously-flagged accounts so a run that only revokes one
      // of several doesn't clear the others' pending re-auth state.
      const prior = parseCalendarReauthEmails(await getSetting(CAL_GOOGLE_REAUTH_SETTING_KEY));
      const merged = Array.from(new Set([...prior, ...summary.reauthEmails]));
      await setSetting(CAL_GOOGLE_REAUTH_SETTING_KEY, JSON.stringify(merged));
    }
  } finally {
    running = false;
  }
  return summary;
}

/** Whether any Google account is connected (drives keeping the background task alive). */
export async function hasConnectedGoogleAccounts(): Promise<boolean> {
  const accounts = parseCalendarAccounts(await getSetting(CAL_CONNECTED_SETTING_KEY));
  return accounts.some((a) => !!a.email);
}

/**
 * Parse the persisted re-auth marker (a JSON array of emails) into a string list.
 * Pure + defensive so UI can decode `useSetting(CAL_GOOGLE_REAUTH_SETTING_KEY)`
 * the same way this module writes it, without an async read.
 */
export function parseCalendarReauthEmails(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string') : [];
  } catch {
    return [];
  }
}

/** Emails flagged as needing re-auth (rejected refresh token). Best-effort/never throws. */
export async function getCalendarReauthNeeded(): Promise<string[]> {
  return parseCalendarReauthEmails(await getSetting(CAL_GOOGLE_REAUTH_SETTING_KEY));
}

/**
 * Clear the re-auth flag. With an `email`, drops just that account (so a
 * successful reconnect of one account doesn't hide another that still needs it);
 * with no argument, clears every flagged account (e.g. on disconnect).
 */
export async function clearCalendarReauthNeeded(email?: string): Promise<void> {
  if (!email) {
    await setSetting(CAL_GOOGLE_REAUTH_SETTING_KEY, '[]');
    return;
  }
  const target = email.trim().toLowerCase();
  const remaining = (await getCalendarReauthNeeded()).filter((e) => e !== target);
  await setSetting(CAL_GOOGLE_REAUTH_SETTING_KEY, JSON.stringify(remaining));
}

/**
 * Fire-and-forget trigger for UI callers (Where focus, app launch). Runs the
 * throttled sync in the background and swallows errors — the caller never waits
 * and never sees a rejection.
 */
export function triggerGoogleCalendarSync(): void {
  void syncGoogleCalendars().catch(() => {});
}
