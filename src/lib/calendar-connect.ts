import { CAL_CONNECTED_SETTING_KEY, getSetting, setSetting } from '@/data/repository';
import {
  addOrUpdateCalendarAccount,
  calendarAccountsSubtitle,
  parseCalendarAccounts,
  serializeCalendarAccounts,
} from '@/lib/calendar-accounts';
import { clearCalendarReauthNeeded } from '@/lib/calendar-google-sync';
import { registerCalendarSyncTask } from '@/lib/calendar-sync';
import { saveCalendarRefreshToken } from '@/lib/calendar-tokens';
import { notifyImportComplete } from '@/lib/circle-resort';
import { importGoogleCalendar, type GoogleCalendarProgress } from '@/lib/google-calendar';
import { rescoreInBackground } from '@/lib/scoring';

// Persisted "connected" marker for the Calendar OAuth source, shared with the repository so
// connect + disconnect write/clear the same key.
const CAL_GOOGLE_KEY = CAL_CONNECTED_SETTING_KEY;

/** The connected-account summary produced by a successful Google Calendar import. */
export type GoogleCalendarConnectOutcome = {
  /** Emails that gained a NEW meeting this run (0 on a re-sync with nothing new). */
  people: number;
  /** The account email the import authenticated as. */
  email: string;
  /** Subtitle reflecting every connected account (falls back to this run's summary). */
  message: string;
};

/**
 * Shared Google-Calendar CONNECT success routine — the post-token path every connect surface runs
 * once it holds an access token. Given the access token (and, when offline access was granted, a
 * refresh token) it imports the calendar, persists the refresh token + connected account, registers
 * background sync, rescopes/notifies, and returns the account summary.
 *
 * Used by BOTH the in-app "Connect sources" hub (`connect-sources.tsx`, which wraps this in React
 * state + progress) and the desktop chrome's import-panel bridge (`DesktopCalendarConnectBridge.tsx`,
 * which serializes the result back to the host). Keeping the routine here means neither surface
 * re-implements the importer/persistence side-effects.
 *
 * Throws only if `importGoogleCalendar` throws; callers decide how to surface that (retry copy on the
 * hub, `{ ok:false, error }` envelope on the bridge). The persistence + background writes are
 * fire-and-forget (`void`), matching the original inline behavior.
 *
 * @param accessToken OAuth access token from the mobile exchange or a desktop bridge.
 * @param refreshToken Offline-access refresh token, persisted for background auto-sync when present.
 * @param onProgress Optional import-progress callback (the hub uses it to drive its "Reading…" copy).
 */
export async function importAndRecordGoogleCalendar(
  accessToken: string,
  refreshToken?: string,
  onProgress?: GoogleCalendarProgress,
): Promise<GoogleCalendarConnectOutcome> {
  const result = await importGoogleCalendar(accessToken, onProgress);
  // Persist the refresh token (keyed by account email) so the background auto-sync can pull new
  // events later without a re-auth. Google returns it only when offline access was granted (both the
  // mobile OAuth params and the desktop bridge request it); on a rare consent-reuse it may be absent,
  // in which case this account still works but only refreshes on a manual reconnect.
  if (refreshToken && result.email) {
    void saveCalendarRefreshToken(result.email, refreshToken);
    // Clear only THIS account's re-auth flag so reconnecting one account doesn't hide another that
    // still needs it.
    void clearCalendarReauthNeeded(result.email);
  }
  // Ensure the periodic background task is running so auto-sync fires even for a Google-only user who
  // never granted on-device calendar access.
  void registerCalendarSyncTask();
  // `result.people` counts emails that gained a NEW meeting this run, so a re-sync of an already-
  // imported calendar legitimately reports 0 — that's "nothing new", NOT "only frequent contacts were
  // kept" (every attendee of a <=8-person meeting is imported regardless of frequency). Keep the copy
  // accurate so a re-sync doesn't read as a frequency filter.
  const msg =
    result.people > 0
      ? `Sorted ${result.people} people from your meetings`
      : 'Connected — no new meeting contacts';
  // Add-or-update this account in the connected list (read fresh so a sequential "Add another" /
  // "Reconnect" sees the just-persisted account), then compute a subtitle reflecting every account.
  const existing = parseCalendarAccounts(await getSetting(CAL_GOOGLE_KEY));
  const accounts = addOrUpdateCalendarAccount(existing, { email: result.email, message: msg });
  void setSetting(CAL_GOOGLE_KEY, serializeCalendarAccounts(accounts));
  rescoreInBackground();
  void notifyImportComplete('calendar');
  return {
    people: result.people,
    email: result.email,
    message: calendarAccountsSubtitle(accounts) ?? msg,
  };
}
