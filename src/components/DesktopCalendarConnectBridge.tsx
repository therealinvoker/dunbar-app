import { useEffect } from 'react';
import { Platform } from 'react-native';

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
import { importGoogleCalendar } from '@/lib/google-calendar';
import { rescoreInBackground } from '@/lib/scoring';

/**
 * Desktop (Electron web) Google Calendar CONNECT bridge — the guest→host counterpart of
 * {@link DesktopWriteBridge} / {@link DesktopSyncBridge}, for the desktop CHROME's batch-import panel.
 *
 * The panel's "Google Calendar" row has a real "Connect" button. Clicking it runs the loopback + PKCE
 * OAuth in the desktop MAIN process (dunbar-desktop `lib/googleCalendarOauth.js`), which then forwards
 * the minted tokens INTO this app view through the shared write bridge
 * (`mcpWriteBridge.forwardWrite('connectGoogleCalendar', …)` → this hook). We run the SAME success path
 * the in-app connect uses — the REAL `importGoogleCalendar`, refresh-token persistence, connected-
 * account settings, and background-sync registration — so the shell never re-implements the importer.
 * (This mirrors `connect-sources.tsx`'s `finishGoogleCalendarConnect`, but returns a serializable
 * result over `executeJavaScript` instead of driving React state.)
 *
 * Always RESOLVES with a structured value (never rejects) so the host reads a clean result back — an
 * import failure / cancelled connect comes back as `{ ok:false, error }`. Web/desktop only; a no-op on
 * native (the mobile connect flow already lives in `connect-sources.tsx`).
 */

const CAL_GOOGLE_KEY = CAL_CONNECTED_SETTING_KEY;

type ConnectGoogleCalendarInput = { accessToken?: string; refreshToken?: string };
type ConnectGoogleCalendarResult =
  | { ok: true; people: number; email: string; message: string }
  | { ok: false; error: string };

export function DesktopCalendarConnectBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarConnectGoogleCalendar?: (
        input: ConnectGoogleCalendarInput,
      ) => Promise<ConnectGoogleCalendarResult>;
    };

    w.__dunbarConnectGoogleCalendar = async (input) => {
      const accessToken = input && typeof input.accessToken === 'string' ? input.accessToken : '';
      const refreshToken =
        input && typeof input.refreshToken === 'string' && input.refreshToken ? input.refreshToken : undefined;
      if (!accessToken) return { ok: false, error: 'missing access token' };
      try {
        const result = await importGoogleCalendar(accessToken);
        // Persist the refresh token (keyed by account email) so the background auto-sync can pull new
        // events later without a re-auth. Google returns it only when offline access was granted (the
        // desktop bridge requests it); on a rare consent-reuse it may be absent — the account still
        // works but only refreshes on a manual reconnect.
        if (refreshToken && result.email) {
          void saveCalendarRefreshToken(result.email, refreshToken);
          void clearCalendarReauthNeeded(result.email);
        }
        // Ensure the periodic background task runs so auto-sync fires even for a Google-only user.
        void registerCalendarSyncTask();
        const msg =
          result.people > 0
            ? `Sorted ${result.people} people from your meetings`
            : 'Connected — no new meeting contacts';
        // Add-or-update this account in the connected list (read fresh so a sequential "Reconnect" sees
        // the just-persisted account), then compute the subtitle reflecting every connected account.
        const existing = parseCalendarAccounts(await getSetting(CAL_GOOGLE_KEY));
        const accounts = addOrUpdateCalendarAccount(existing, { email: result.email, message: msg });
        void setSetting(CAL_GOOGLE_KEY, serializeCalendarAccounts(accounts));
        rescoreInBackground();
        void notifyImportComplete('calendar');
        return {
          ok: true,
          people: result.people,
          email: result.email,
          message: calendarAccountsSubtitle(accounts) ?? msg,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    return () => {
      delete w.__dunbarConnectGoogleCalendar;
    };
  }, []);

  return null;
}
