import { useEffect } from 'react';
import { Platform } from 'react-native';

import { importAndRecordGoogleCalendar } from '@/lib/calendar-connect';

/**
 * Desktop (Electron web) Google Calendar CONNECT bridge — the guest→host counterpart of
 * {@link DesktopWriteBridge} / {@link DesktopSyncBridge}, for the desktop CHROME's batch-import panel.
 *
 * The panel's "Google Calendar" row has a real "Connect" button. Clicking it runs the loopback + PKCE
 * OAuth in the desktop MAIN process (dunbar-desktop `lib/googleCalendarOauth.js`), which then forwards
 * the minted tokens INTO this app view through the shared write bridge
 * (`mcpWriteBridge.forwardWrite('connectGoogleCalendar', …)` → this hook). We run the SAME success path
 * the in-app connect uses — the REAL `importGoogleCalendar`, refresh-token persistence, connected-
 * account settings, and background-sync registration — via the shared `importAndRecordGoogleCalendar`
 * helper, so the shell never re-implements the importer. (The in-app hub calls that same helper from
 * `connect-sources.tsx`; here we return a serializable result over `executeJavaScript` instead of
 * driving React state.)
 *
 * Always RESOLVES with a structured value (never rejects) so the host reads a clean result back — an
 * import failure / cancelled connect comes back as `{ ok:false, error }`. Web/desktop only; a no-op on
 * native (the mobile connect flow already lives in `connect-sources.tsx`).
 */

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
        // Shared success routine (import + refresh-token persistence + connected-account settings +
        // background-sync registration), also used by the in-app hub. The desktop chrome has no
        // in-view progress UI, so no progress callback is passed.
        const outcome = await importAndRecordGoogleCalendar(accessToken, refreshToken);
        return {
          ok: true,
          people: outcome.people,
          email: outcome.email,
          message: outcome.message,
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
