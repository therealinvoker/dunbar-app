import * as AuthSession from 'expo-auth-session';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BrandLogo } from '@/components/BrandLogo';
import { Button } from '@/components/Button';
import { CalendarConnectedMenu } from '@/components/CalendarConnectedMenu';
import { Card } from '@/components/Card';
import { requestOpenConnectSync } from '@/components/DesktopNavBridge';
import { DisconnectCalendarDialog } from '@/components/DisconnectCalendarDialog';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type BrandMarkName } from '@/constants/brand-logos';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  CAL_CONNECTED_SETTING_KEY,
  disconnectCalendar,
  getSetting,
  setSetting,
} from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { captureEvent } from '@/lib/analytics';
import { calendarAccountsSubtitle, parseCalendarAccounts } from '@/lib/calendar-accounts';
import { importAndRecordGoogleCalendar } from '@/lib/calendar-connect';
import {
  CAL_GOOGLE_REAUTH_SETTING_KEY,
  clearCalendarReauthNeeded,
  parseCalendarReauthEmails,
} from '@/lib/calendar-google-sync';
import { startCalendarImport, useCalendarSync } from '@/lib/calendar-sync';
import { clearCalendarRefreshTokens } from '@/lib/calendar-tokens';
import { notifyImportComplete } from '@/lib/circle-resort';
import { GOOGLE_CALENDAR_CLIENT, GOOGLE_DISCOVERY } from '@/lib/google-oauth';
import { CAL_IMPORT_DIAG_KEY, type CalImportDiag } from '@/lib/google-calendar';
import { importFromFile } from '@/lib/import-file';
import { recordInterest } from '@/lib/interest';
import { metaImportToast, startMetaImport, useMetaImport, type MetaTarget } from '@/lib/meta-import';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { rescoreInBackground, startContactsImport, useContactsImport } from '@/lib/scoring';

// Required so the in-app browser closes itself after the OAuth redirect (Google Calendar).
WebBrowser.maybeCompleteAuthSession();

// Persisted "connected" marker for the Calendar OAuth source, shared with the repository so
// connect + disconnect write/clear the same key. We store the success summary string too.
const CAL_GOOGLE_KEY = CAL_CONNECTED_SETTING_KEY;

// The Calendar OAuth client has its own redirect scheme (the reversed client id), so the
// consent screen stays scope-specific.
const CALENDAR_REDIRECT_URI = AuthSession.makeRedirectUri({
  native: `${GOOGLE_CALENDAR_CLIENT.reversedClientId}:/oauthredirect`,
});

// Hosted spreadsheet template (name/email/phone + birthday/mailing address/notes) served as a
// static asset by the Dunbar website Worker. Opening it downloads a CSV the user fills in and
// re-imports. Shared verbatim with the (removed) legacy `onboarding/connect` screen's Spreadsheet row.
const SPREADSHEET_TEMPLATE_URL = 'https://thedunbar.app/spreadsheet-template.csv';

// Meta "Download Your Information" landing pages (Accounts Center). Opening these in the browser
// starts the export the user later imports as a .zip. These are the same URLs the desktop app uses.
const IG_DYI_URL = 'https://accountscenter.instagram.com/info_and_permissions/dyi/';
const FB_DYI_URL = 'https://accountscenter.facebook.com/info_and_permissions/dyi/';

// Desktop download affordance (native "Desktop Import"). A QR is unsuitable phone→Mac, so instead we
// let the user carry the download link to their computer: a readable short URL that opens the actual
// download page, plus "Email me the link" (composed through the user's preferred email client) and
// "Copy link" (expo-clipboard). FLAG: this official desktop-download URL is not yet served by the
// website Worker — confirm/create `thedunbar.app/desktop`.
const DESKTOP_DOWNLOAD_URL = 'https://thedunbar.app/desktop';
const DESKTOP_DOWNLOAD_URL_LABEL = 'thedunbar.app/desktop';
// Prefilled subject/body for the "Email me the link" compose (recipient left blank — the user emails
// it to themselves / their computer). Routed through the shared preferred-email-client composer.
const DESKTOP_DOWNLOAD_EMAIL_SUBJECT = 'Dunbar for Mac';
const DESKTOP_DOWNLOAD_EMAIL_BODY = `Download the Dunbar desktop app: ${DESKTOP_DOWNLOAD_URL}`;

// Logos-only summary of what the Mac app can bring in. Reuses the same brand logo/color convention as
// the connect rows below — the marks come from the shared vendored set (`@/constants/brand-logos`;
// Simple Icons for real brands, a generic system glyph for iMessage — see that file for the trademark
// note). Order: iMessage, Email, WhatsApp, Facebook, Instagram.
const DESKTOP_LOGOS: { key: string; name: string; logo: BrandMarkName; color: string }[] = [
  { key: 'imessage', name: 'iMessage', logo: 'imessage', color: '#34DA50' },
  { key: 'email', name: 'Email', logo: 'email', color: '#B5635A' },
  { key: 'whatsapp', name: 'WhatsApp', logo: 'whatsapp', color: '#25D366' },
  { key: 'facebook', name: 'Facebook', logo: 'facebook', color: '#1877F2' },
  { key: 'instagram', name: 'Instagram', logo: 'instagram', color: '#E1306C' },
];

const META: { target: MetaTarget; name: string; logo: BrandMarkName; color: string; url: string }[] = [
  { target: 'instagram', name: 'Instagram', logo: 'instagram', color: '#E1306C', url: IG_DYI_URL },
  { target: 'facebook', name: 'Facebook', logo: 'facebook', color: '#1877F2', url: FB_DYI_URL },
];

// --- "Last sync details" formatting helpers (pure) -----------------------------------------------
// Kept module-level (not hooks) so they're trivially testable and not recreated per render.

/** Local, human-readable date+time for a diagnostic epoch-ms value. */
function formatLocalDateTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

/** Short relative age for the "Last sync" line, falling back to a local date for older syncs. */
function formatRelativeAge(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 'unknown';
  const minutes = Math.round((Date.now() - t) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(t).toLocaleDateString();
}

// --- Desktop Google Calendar OAuth bridge ---------------------------------------------------------
// The mobile Google-Calendar connect uses `expo-auth-session` (custom-scheme redirect + window.open
// consent), which cannot run inside the Electron desktop <webview>. The desktop shell's preload
// (dunbar-desktop/preload-app.js) instead exposes `window.__dunbarDesktop.connectGoogleCalendar()`,
// which runs a native loopback + PKCE Authorization-Code flow in the SYSTEM browser (offline access,
// the app's `calendar.readonly` scope) and RESOLVES — never throws — with the tokens on success or an
// error envelope on cancel/deny/timeout/error. When present, the connect handler runs it in place of
// `promptAsync` and feeds the returned access/refresh tokens into the SAME success path as mobile.

/** The shape the desktop bridge resolves with (mirrors preload-app.js `gcal-connect`). */
type DesktopGoogleCalendarResult =
  | { ok: true; accessToken: string; refreshToken?: string; expiresIn?: number }
  | { ok: false; error?: string };

/**
 * The desktop shell's native Google Calendar OAuth bridge, or `undefined` off-desktop (native /
 * standalone web), where the channel is simply absent so the desktop branch is skipped. Bound to its
 * host object so the `this` inside the preload wrapper stays intact.
 */
function getDesktopGoogleCalendarConnect():
  | (() => Promise<DesktopGoogleCalendarResult>)
  | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = (
    window as unknown as {
      __dunbarDesktop?: { connectGoogleCalendar?: () => Promise<DesktopGoogleCalendarResult> };
    }
  ).__dunbarDesktop;
  return typeof bridge?.connectGoogleCalendar === 'function'
    ? bridge.connectGoogleCalendar.bind(bridge)
    : undefined;
}

/** Newest/oldest parseable start (epoch ms) across every calendar row, or null when none. */
function eventBounds(diag: CalImportDiag): { newestMs: number | null; oldestMs: number | null } {
  const lastStarts = diag.calendars
    .map((cal) => Date.parse(cal.lastStart))
    .filter((n) => !Number.isNaN(n));
  const firstStarts = diag.calendars
    .map((cal) => Date.parse(cal.firstStart))
    .filter((n) => !Number.isNaN(n));
  return {
    newestMs: lastStarts.length ? Math.max(...lastStarts) : null,
    oldestMs: firstStarts.length ? Math.min(...firstStarts) : null,
  };
}

/**
 * "Connect sources" — the single, self-sufficient connection hub for both first-run onboarding
 * and the Settings entry. It wires up every signal source: (1) Calendar, Contacts & Spreadsheet
 * grouped in one card (iPhone `expo-calendar` + Google Calendar OAuth + Outlook interest, Contacts
 * import, and the shared file importer — no longer delegating to any other screen), (2) the
 * "Desktop Import" section (the native-only Mac desktop-sync logos card that covers iMessage / Email /
 * WhatsApp / Facebook / Instagram, imported from the desktop app), and (3) a
 * "Social" section (Instagram / Facebook on-phone Meta archive import + X interest).
 *
 * Pure orchestration + guidance: it reuses the existing importers (`startMetaImport`,
 * `startContactsImport`, `startCalendarImport`, `importGoogleCalendar`, `importFromFile`) and the
 * shared calendar-account helpers rather than adding any new import engine. The desktop QR needs no
 * in-app scanner — iOS Camera opens `dunbar://import?…`, handled by the `/import` route — so this
 * stays OTA-safe (no camera/barcode native module).
 */
export default function ConnectSources() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  // Shared email-send launcher: composes through the user's chosen email app, opening the one-time
  // EmailClientPicker sheet the first time an email is sent with no client chosen yet.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  const insets = useSafeAreaInsets();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  // FIRST RUN vs Settings. Only the first-run entry (reached from tips.tsx with
  // `entry: 'onboarding'`) completes onboarding and offers the post-import "See my
  // circles" path; the Settings entry ('settings', or no entry) just dismisses
  // back so a returning user importing more sources is never yanked to Circles.
  const isFirstRun = entry === 'onboarding';

  // DESKTOP WEB vs native framing. On desktop (Electron web) this consolidated
  // screen IS the "Connections" view (the desktop Settings ▸ Connections
  // equivalent), so the phone-first headline "Bring every conversation into one
  // place." is reframed as the connections hub. Native keeps its original copy
  // verbatim — the swap is gated on `Platform.OS === 'web'`.
  const isWeb = Platform.OS === 'web';

  // First-run only: flips true the first time an import on this screen actually
  // brings people in, which reveals the "See my circles" CTA. Resort itself still
  // runs inside each importer via `notifyImportComplete`; this flag is UI only.
  // The banner it drives is desktop/web-only (see the render guard below) — native
  // first-run finishes via the footer button exactly as the legacy screen did.
  const [firstRunImported, setFirstRunImported] = useState(false);

  // Complete first-run onboarding and land in Circles (where the guided tour
  // runs), mirroring the legacy `onboarding/connect` finish path: persist
  // `onboarding_complete` so first-run gating (`src/app/index.tsx`) treats the
  // next launch as a returning user, then re-arm the daily nudge. This finish
  // path runs on ALL platforms — it is the pre-existing native behavior.
  const finishOnboarding = async () => {
    // Activation funnel: onboarding finished. `imported_any` reflects whether any
    // import on this screen actually brought people in this session. Non-PII.
    void captureEvent('onboarding_completed', { imported_any: firstRunImported });
    await setSetting('onboarding_complete', '1');
    void syncDailyNudgeFromSettings();
    router.replace('/(tabs)/circles');
  };

  // DESKTOP (Electron web) onboarding handoff. On desktop, onboarding page 3 does NOT drive this RN
  // connect hub — it hands off to the desktop shell's native "Connect & Sync" overlay ("Import from
  // this Mac"), the SAME surface Settings ▸ Connect sources opens. Scoped strictly to first-run
  // desktop onboarding: native mobile is untouched (gated on `isWeb`), and Settings entries on web
  // never reach here (they call the bridge directly).
  const isDesktopHandoff = isWeb && isFirstRun;

  // Fire the guest→host bridge as EARLY as possible — synchronously in the render pass, BEFORE the
  // screen paints — so the shell opens its overlay without the RN hub ever painting a frame first
  // (the earlier effect-based bump let the hub flash for a frame or two). A ref one-shot keeps it to a
  // single bump across re-renders / Strict Mode double-invokes; a double bump would be harmless anyway
  // (the shell opens once per counter increase). The screen also renders nothing but the app
  // background while this is in progress — see the render guard below.
  const handoffFired = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- intentional render-phase one-shot: fire the guest→host bridge synchronously during render (before first paint) so the RN hub never flashes; the ref guards a single bump across re-renders / Strict Mode double-invokes (see comment above). Not moved to an effect on purpose.
  if (isDesktopHandoff && !handoffFired.current) {
    handoffFired.current = true;
    requestOpenConnectSync();
  }

  // Persist `onboarding_complete` on the desktop handoff so the shell's post-import "Continue" (which
  // navigates the app view to Circles) lands the user as a returning user on the next app-view load.
  // Kept in an effect because the write is async; the render suppression is what prevents the flash.
  useEffect(() => {
    if (!isDesktopHandoff) return;
    void setSetting('onboarding_complete', '1');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount for the desktop handoff
  }, []);

  // Activation funnel: reaching the connect step DURING first-run onboarding.
  // Gated on `isFirstRun` so a returning user opening this hub from Settings does
  // not count as an onboarding step. Fires once on mount; best-effort/non-PII.
  useEffect(() => {
    if (!isFirstRun) return;
    void captureEvent('onboarding_step_viewed', { step: 'connect' });
    void captureEvent('onboarding_connect_reached');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount for the onboarding entry
  }, []);

  // Meta archive import runs off the press handler with progress in a shared store; reflect it on
  // the matching row and toast once on a running→done transition.
  const meta = useMetaImport();
  const prevMetaStatus = useRef(meta.status);
  useEffect(() => {
    const prev = prevMetaStatus.current;
    prevMetaStatus.current = meta.status;
    if (prev === 'running' && meta.status === 'done') {
      // HTML archives (Meta's default) append a non-blocking "re-request JSON" nudge; JSON: none.
      showSuccessToast(metaImportToast(meta));
      void captureEvent('source_connect_succeeded', {
        source: 'meta',
        added_count: meta.imported,
        updated_count: meta.updated,
        during_onboarding: isFirstRun,
      });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reveal the first-run CTA in response to an external import completing (running→done edge)
      if (isFirstRun && meta.imported + meta.updated > 0) setFirstRunImported(true);
    } else if (prev === 'running' && meta.status === 'error') {
      void captureEvent('source_connect_failed', { source: 'meta', reason: 'unavailable' });
    }
  }, [meta, isFirstRun]);

  // Social accordion: Instagram and Facebook each collapse by DEFAULT; the brand header (logo + name
  // + the "Export your data…" line) toggles the visibility of that row's Request/Import buttons and
  // the DYI guidance below it. Independent per target, and reusing the same ClosenessByCircle chevron
  // pattern (`›` rotated 90° when expanded) as the Calendar accordion above.
  const [metaExpanded, setMetaExpanded] = useState<Record<MetaTarget, boolean>>({
    instagram: false,
    facebook: false,
  });

  const metaBusy = (target: MetaTarget) => meta.target === target && meta.status === 'running';
  const metaMessage = (target: MetaTarget): string | undefined => {
    if (meta.target !== target) return undefined;
    if (meta.status === 'running') return `Reading your messages… ${Math.round(meta.fraction * 100)}%`;
    if (meta.status === 'done') {
      const total = meta.imported + meta.updated;
      return total > 0 ? `Sorted ${total} people from your messages` : 'No new people in that file';
    }
    if (meta.status === 'error') return meta.error;
    return undefined;
  };

  // Contacts import + scoring runs in the background; reflect the shared store, and toast on the
  // running→done transition.
  const contacts = useContactsImport();
  const prevContactsStatus = useRef(contacts.status);
  useEffect(() => {
    const prev = prevContactsStatus.current;
    prevContactsStatus.current = contacts.status;
    if (prev === 'running' && contacts.status === 'done') {
      showSuccessToast('Contacts updated');
      void captureEvent('source_connect_succeeded', {
        source: 'contacts',
        added_count: contacts.imported,
        updated_count: 0,
        during_onboarding: isFirstRun,
      });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reveal the first-run CTA in response to an external import completing (running→done edge)
      if (isFirstRun && contacts.imported > 0) setFirstRunImported(true);
    } else if (prev === 'running' && contacts.status === 'error') {
      void captureEvent('source_connect_failed', {
        source: 'contacts',
        reason: contacts.unavailable ? 'unavailable' : 'permission',
      });
    }
  }, [contacts.status, contacts.imported, contacts.unavailable, isFirstRun]);

  // Spreadsheet (XLS / CSV / Google Sheets) import — merged in from the legacy `onboarding/connect`
  // screen so Connect sources is the single complete hub. Reuses the exact same on-device importer
  // (`importFromFile`) and post-import side effects (`rescoreInBackground` + `notifyImportComplete`)
  // as the old screen — no new import engine. Note: `importFromFile` is native-only (it returns
  // "Not available on this device" on web), which surfaces here as the row message on desktop.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetMessage, setSheetMessage] = useState<string | undefined>(undefined);
  const importSpreadsheet = async () => {
    void captureEvent('source_connect_started', { source: 'spreadsheet' });
    setSheetBusy(true);
    const r = await importFromFile();
    setSheetBusy(false);
    if (r.canceled) {
      void captureEvent('source_connect_failed', { source: 'spreadsheet', reason: 'cancel' });
      return;
    }
    if (r.error) {
      setSheetMessage(r.error);
      void captureEvent('source_connect_failed', { source: 'spreadsheet', reason: 'unavailable' });
      return;
    }
    const changed = r.count > 0 || (r.updated ?? 0) > 0;
    setSheetMessage(
      r.count > 0
        ? `Imported ${r.count} contacts`
        : (r.updated ?? 0) > 0
          ? `Updated ${r.updated} contacts`
          : 'No new contacts in that file',
    );
    if (changed) {
      rescoreInBackground();
      void captureEvent('source_connect_succeeded', {
        source: 'spreadsheet',
        added_count: r.count,
        updated_count: r.updated ?? 0,
        during_onboarding: isFirstRun,
      });
      void notifyImportComplete('spreadsheet', { added: r.count, updated: r.updated ?? 0 });
      if (isFirstRun) setFirstRunImported(true);
    }
  };

  const contactsBusy = contacts.status === 'running';
  const contactsMessage =
    contacts.status === 'running'
      ? `Syncing… ${Math.round(contacts.fraction * 100)}% — you can leave`
      : contacts.status === 'done'
        ? contacts.imported > 0
          ? `Imported ${contacts.imported.toLocaleString()} contacts`
          : 'Contacts updated'
        : contacts.status === 'error'
          ? contacts.unavailable
            ? 'Not available on this device'
            : 'Permission needed — tap to retry'
          : 'Your address book — the people you already know';

  // --- Calendar: iPhone (on-device) + Google Calendar OAuth + Outlook (interest) ---
  // Lifted from the legacy `onboarding/connect` screen so Connect sources is self-sufficient. Reuses
  // the shared calendar libs (`useCalendarSync`/`startCalendarImport`, `importGoogleCalendar`, and
  // the calendar-account helpers) — no reimplemented OAuth or import logic.
  const cal = useCalendarSync();
  const iphoneBusy = cal.status === 'running';
  const iphoneUnavailable = cal.status === 'error' && cal.unavailable;
  const iphoneMessage =
    cal.status === 'running'
      ? `Scanning your meetings… ${Math.round(cal.fraction * 100)}%`
      : cal.status === 'done'
        ? cal.imported > 0
          ? `Imported ${cal.imported.toLocaleString()} from your meetings`
          : 'No meeting contacts found'
        : cal.status === 'error'
          ? cal.unavailable
            ? 'Not available on this device'
            : 'Permission needed — tap to retry'
          : 'Any calendar synced to this device';
  // Reveal the first-run CTA once an on-device calendar scan actually brings people in.
  const prevCalStatus = useRef(cal.status);
  useEffect(() => {
    const prev = prevCalStatus.current;
    prevCalStatus.current = cal.status;
    if (prev === 'running' && cal.status === 'done') {
      void captureEvent('source_connect_succeeded', {
        source: 'calendar',
        added_count: cal.imported,
        updated_count: 0,
        during_onboarding: isFirstRun,
      });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reveal the first-run CTA in response to an external import completing (running→done edge)
      if (isFirstRun && cal.imported > 0) setFirstRunImported(true);
    } else if (prev === 'running' && cal.status === 'error') {
      void captureEvent('source_connect_failed', {
        source: 'calendar',
        reason: cal.unavailable ? 'unavailable' : 'permission',
      });
    }
  }, [cal.status, cal.imported, cal.unavailable, isFirstRun]);

  // Google Calendar OAuth (read-only, scope-specific client) — success handled by the effect below.
  const [calRequest, calResponse, calPrompt] = AuthSession.useAuthRequest(
    {
      clientId: GOOGLE_CALENDAR_CLIENT.clientId,
      scopes: GOOGLE_CALENDAR_CLIENT.scopes,
      redirectUri: CALENDAR_REDIRECT_URI,
      usePKCE: true,
      // `access_type=offline` + `prompt=consent` make Google return a REFRESH
      // token (not just a one-hour access token), which the background auto-sync
      // uses to pull new events without the user re-authing. `consent` is
      // required for Google to re-issue a refresh token to an already-consented
      // account; `select_account` still lets a different account be chosen for
      // "Add another" / "Refresh".
      extraParams: { access_type: 'offline', prompt: 'consent select_account' },
    },
    GOOGLE_DISCOVERY,
  );

  const [calGoogleStatus, setCalGoogleStatus] = useState<'idle' | 'connecting' | 'connected'>('idle');
  const [calGoogleMessage, setCalGoogleMessage] = useState<string | undefined>(undefined);
  const [showCalMenu, setShowCalMenu] = useState(false);
  const [showCalDisconnect, setShowCalDisconnect] = useState(false);
  // Calendar sub-section accordion: the Calendar header is tappable and toggles the visibility of its
  // provider rows (iPhone / Google Calendar / Outlook). Collapsed by default — Contacts and
  // Spreadsheet below stay always-visible. Reuses the ClosenessByCircle chevron pattern (a `›` glyph
  // rotated 90° when expanded) so the disclosure indicator is visually consistent with the app.
  const [calExpanded, setCalExpanded] = useState(false);
  // "Last sync details" diagnostic panel. `importGoogleCalendar` persists a compact summary of
  // every run under `CAL_IMPORT_DIAG_KEY`; we read it async on mount and after each Google sync
  // completes (keyed on `calGoogleStatus`) so a user on a production device — where `console.log`
  // is invisible — can READ the real numbers (newest stored event, totals, drops) off-screen.
  const [importDiag, setImportDiag] = useState<CalImportDiag | null>(null);
  const [syncDetailsExpanded, setSyncDetailsExpanded] = useState(false);

  // Google-Calendar SUCCESS handler — the post-token path both the mobile OAuth exchange and the
  // desktop OAuth bridge run once they have an access token. The import + refresh-token persistence +
  // connected-account settings + background-sync registration live in the shared
  // `importAndRecordGoogleCalendar` helper (also used by `DesktopCalendarConnectBridge`); this wrapper
  // adds only the hub's React state — the live "Reading…" progress copy, the connected subtitle, and
  // the first-run imported flag.
  const finishGoogleCalendarConnect = async (accessToken: string, refreshToken?: string) => {
    try {
      const outcome = await importAndRecordGoogleCalendar(accessToken, refreshToken, (f) => {
        setCalGoogleStatus('connecting');
        setCalGoogleMessage(`Reading your calendar… ${Math.round(f * 100)}%`);
      });
      setCalGoogleStatus('connected');
      setCalGoogleMessage(outcome.message);
      void captureEvent('source_connect_succeeded', {
        source: 'google_calendar',
        added_count: outcome.people,
        updated_count: 0,
        during_onboarding: isFirstRun,
      });
      if (isFirstRun && outcome.people > 0) setFirstRunImported(true);
    } catch {
      setCalGoogleStatus('idle');
      setCalGoogleMessage("Couldn't read your calendar — tap to retry");
      void captureEvent('source_connect_failed', { source: 'google_calendar', reason: 'network' });
    }
  };

  useEffect(() => {
    if (!calResponse) return;
    if (calResponse.type !== 'success') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the auth tile in response to an external OAuth redirect result
      setCalGoogleStatus('idle');
      return;
    }
    const code = calResponse.params.code;
    if (!code || !calRequest) {
      setCalGoogleStatus('idle');
      setCalGoogleMessage("Couldn't connect — tap to retry");
      return;
    }
    (async () => {
      let token: AuthSession.TokenResponse;
      try {
        token = await AuthSession.exchangeCodeAsync(
          {
            clientId: GOOGLE_CALENDAR_CLIENT.clientId,
            code,
            redirectUri: CALENDAR_REDIRECT_URI,
            extraParams: { code_verifier: calRequest.codeVerifier ?? '' },
          },
          GOOGLE_DISCOVERY,
        );
      } catch {
        setCalGoogleStatus('idle');
        setCalGoogleMessage("Couldn't read your calendar — tap to retry");
        return;
      }
      await finishGoogleCalendarConnect(token.accessToken, token.refreshToken ?? undefined);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calResponse]);

  // Load the persisted last-import diagnostic. Re-reads whenever the Google session status changes
  // (e.g. flips to 'connected' after a sync) so the panel reflects the freshest summary. Parsed
  // defensively — an absent or malformed value simply leaves the panel hidden.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = await getSetting(CAL_IMPORT_DIAG_KEY);
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as CalImportDiag;
        if (!cancelled) setImportDiag(parsed);
      } catch {
        // Absent or invalid diagnostic — leave the panel hidden.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [calGoogleStatus]);

  // Copy the full pretty-printed diagnostic to the clipboard so the user can paste it to us.
  // Reuses the same clipboard + success-toast pattern as the desktop "Copy link" affordance below.
  const copyImportDiag = async () => {
    if (!importDiag) return;
    await Clipboard.setStringAsync(JSON.stringify(importDiag, null, 2));
    showSuccessToast('Details copied');
  };

  // Google connection persists across navigation + relaunch via settings (the in-memory status
  // resets each mount). The live session status wins while connecting/connected; otherwise fall
  // back to the saved marker.
  const calGoogleSaved = useSetting(CAL_GOOGLE_KEY);
  const calAccounts = parseCalendarAccounts(calGoogleSaved);
  const googleConnected = calGoogleStatus === 'connected' || calAccounts.length > 0;
  const googleBusy = calGoogleStatus === 'connecting';
  // A connected account whose refresh token was rejected by the background
  // auto-sync (see `calendar-google-sync`). Reactive so a successful reconnect
  // (which clears the flag) flips the row back to its normal "Manage" state.
  const reauthEmails = parseCalendarReauthEmails(useSetting(CAL_GOOGLE_REAUTH_SETTING_KEY));
  const googleNeedsReauth =
    googleConnected && calAccounts.some((a) => a.email && reauthEmails.includes(a.email));
  const googleMessage = googleNeedsReauth
    ? 'Reconnect to resume automatic updates'
    : (calGoogleMessage ?? calendarAccountsSubtitle(calAccounts) ?? 'Meetings & attendees — read-only');

  // Kick off the Calendar OAuth (shared by first-connect, "Add another", "Refresh", and "Reconnect").
  // On the DESKTOP shell the mobile `expo-auth-session` prompt can't run inside the <webview>, so we
  // route through the native `window.__dunbarDesktop.connectGoogleCalendar()` bridge (system-browser
  // loopback + PKCE) instead and feed its tokens into the SAME success path as mobile. Off-desktop the
  // bridge is absent, so this falls through to the unchanged `promptAsync` flow.
  const startCalendarOAuth = async () => {
    void captureEvent('source_connect_started', { source: 'google_calendar' });
    const desktopConnect = getDesktopGoogleCalendarConnect();
    if (desktopConnect) {
      setCalGoogleStatus('connecting');
      setCalGoogleMessage('Opening Google…');
      // The bridge NEVER throws — a cancel/deny/timeout/error comes back as `{ ok:false, error }`.
      const res = await desktopConnect();
      if (!res.ok) {
        // Graceful no-op for a user cancel (and any failure): reset the tile to its idle "tap to
        // retry" state, mirroring how the mobile flow surfaces a failed/cancelled connect — never a
        // crash. `res.error` is a diagnostic string; we keep the soft, retry-oriented copy.
        setCalGoogleStatus('idle');
        setCalGoogleMessage("Couldn't connect — tap to retry");
        void captureEvent('source_connect_failed', { source: 'google_calendar', reason: 'cancel' });
        return;
      }
      // The desktop bridge requests offline access, so a refresh token should be present (persisted
      // for background auto-sync). If it's missing we still import with the access token — the account
      // works but only refreshes on a manual reconnect (same graceful degradation as mobile).
      await finishGoogleCalendarConnect(res.accessToken, res.refreshToken);
      return;
    }
    if (!calRequest) return;
    setCalGoogleStatus('connecting');
    setCalGoogleMessage('Opening Google…');
    void calPrompt();
  };
  const onGooglePress = () => {
    // A rejected token needs a fresh consent, so go straight to the OAuth flow
    // (Google re-issues a refresh token with our `prompt=consent`); a healthy
    // connected row opens the account menu; otherwise start the first connect.
    if (googleNeedsReauth) {
      void startCalendarOAuth();
      return;
    }
    if (googleConnected) {
      setShowCalMenu(true);
      return;
    }
    void startCalendarOAuth();
  };
  // Disconnect is local-only (nothing server-side to revoke). Clear the marker
  // (and optionally the meetings) to revert the row, and forget every stored
  // refresh token so the background auto-sync stops pulling for this device.
  const handleDisconnectCalendar = (removeMeetings: boolean) => {
    setShowCalDisconnect(false);
    setCalGoogleStatus('idle');
    setCalGoogleMessage(undefined);
    const emails = parseCalendarAccounts(calGoogleSaved).map((a) => a.email).filter(Boolean);
    void clearCalendarRefreshTokens(emails);
    void clearCalendarReauthNeeded();
    void disconnectCalendar({ removeMeetings });
    showSuccessToast(
      removeMeetings ? 'Calendar disconnected · meetings removed' : 'Calendar disconnected',
    );
  };

  // --- Interest-only sources (Microsoft/Outlook calendar, X) ---
  const microsoftInterested = (useSetting('interest_microsoft') ?? '0') !== '0';
  const xInterested = (useSetting('interest_x') ?? '0') !== '0';
  const registerInterest = (source: 'microsoft' | 'x') => {
    void recordInterest(source);
    router.push({ pathname: '/onboarding/interest', params: { source } });
  };

  // Desktop download link handoff (native only). "Email me the link" composes through the user's
  // preferred email client (recipient blank — they send it to themselves), and "Copy link" puts the
  // URL on the clipboard. Both carry the link to wherever the user opens their computer.
  const emailDesktopLink = () =>
    void composeEmail({
      to: '',
      subject: DESKTOP_DOWNLOAD_EMAIL_SUBJECT,
      body: DESKTOP_DOWNLOAD_EMAIL_BODY,
    });
  const copyDesktopLink = async () => {
    await Clipboard.setStringAsync(DESKTOP_DOWNLOAD_URL);
    showSuccessToast('Link copied');
  };

  // DESKTOP first-run handoff: suppress the RN hub entirely so it never paints for a frame before the
  // Electron Connect & Sync overlay opens (the bridge was already fired above). Render a bare,
  // background-colored placeholder — no hub content, no flash. Native mobile and desktop non-first-run
  // (Settings) fall through to the full hub below, unchanged.
  if (isDesktopHandoff) {
    return (
      <View
        style={styles.handoffPlaceholder}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    );
  }

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <View style={styles.top}>
          <Eyebrow>{isWeb ? 'Connections' : 'Connect sources'}</Eyebrow>
          <Display style={styles.headline}>
            {isWeb ? (
              <>
                Every connection in <DisplayEm>one place.</DisplayEm>
              </>
            ) : (
              <>
                Bring every conversation into <DisplayEm>one place.</DisplayEm>
              </>
            )}
          </Display>
          <Body>
            Dunbar reads how often you connect — frequency and last contact only, never the content —
            and it all stays on your device.
          </Body>

          {/* First-run only, DESKTOP/WEB only: once an import brings people in, surface a clear path
              to Circles. Native first-run finishes via the footer button (pre-existing behavior), so
              this extra CTA banner is web-scoped. Returning users importing from Settings never see
              it (gated on `isFirstRun`). Resort already ran inside the importer. */}
          {isFirstRun && firstRunImported && Platform.OS === 'web' ? (
            <Pressable
              onPress={() => void finishOnboarding()}
              accessibilityRole="button"
              accessibilityLabel="See my circles"
              style={styles.seeCircles}>
              <View style={styles.seeCirclesText}>
                <Title style={styles.seeCirclesTitle}>Your circles are ready</Title>
                <Muted style={styles.seeCirclesSub}>
                  We sorted the people you just imported. Take a look — you can add more sources
                  anytime.
                </Muted>
              </View>
              <Text style={styles.seeCirclesArrow}>→</Text>
            </Pressable>
          ) : null}

          {/* 1 — Calendar, Contacts & Spreadsheet — grouped in one card. Each source keeps its own
              controls/handlers; the second and third sources are visually separated with a divider. */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Calendar, Contacts &amp; Spreadsheet</Eyebrow>
            <Card style={styles.card}>
              {/* Calendar (iPhone on-device + Google OAuth + Outlook interest) — ACCORDION: the header
                  toggles the visibility of the provider rows below. Collapsed by default. */}
              <Pressable
                onPress={() => setCalExpanded((v) => !v)}
                accessibilityRole="button"
                accessibilityState={{ expanded: calExpanded }}
                accessibilityLabel={`Calendar, ${calExpanded ? 'collapse' : 'expand'}`}
                style={styles.rowHeader}>
                <View style={[styles.glyph, { backgroundColor: '#7C8B6B' }]}>
                  <BrandLogo name="calendar" />
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Calendar</Title>
                  <Muted style={styles.rowDesc}>People you meet with — weekly meetings are a strong signal</Muted>
                </View>
                <Body style={[styles.chevron, calExpanded && styles.chevronOpen]}>›</Body>
              </Pressable>

              {calExpanded ? (
                <>
                  {/* iPhone (on-device) — durable + non-blocking: continues in the background. */}
                  <View style={styles.providerRow}>
                    <View style={styles.providerText}>
                      <Title style={styles.providerName}>iPhone</Title>
                      <Muted style={styles.rowDesc}>{iphoneMessage}</Muted>
                    </View>
                    <ActionButton
                      label={iphoneUnavailable ? 'N/A' : 'Sync'}
                      kind="secondary"
                      busy={iphoneBusy}
                      disabled={iphoneUnavailable}
                      onPress={() => {
                        void captureEvent('source_connect_started', { source: 'calendar' });
                        startCalendarImport();
                      }}
                      accessibilityLabel="Sync your iPhone calendar"
                    />
                  </View>

                  {/* Google Calendar OAuth (read-only). Connected opens the account menu. */}
                  <View style={styles.providerRow}>
                    <View style={styles.providerText}>
                      <Title style={styles.providerName}>Google Calendar</Title>
                      <Muted style={styles.rowDesc}>{googleMessage}</Muted>
                    </View>
                    <ActionButton
                      label={googleNeedsReauth ? 'Reconnect' : googleConnected ? 'Manage' : 'Connect'}
                      kind={googleNeedsReauth || !googleConnected ? 'primary' : 'secondary'}
                      busy={googleBusy}
                      onPress={onGooglePress}
                      accessibilityLabel={
                        googleNeedsReauth ? 'Reconnect Google Calendar' : 'Connect Google Calendar'
                      }
                    />
                  </View>

                  {/* Last sync details — a read-only diagnostic panel shown only when a Google
                      account is connected AND a stored import summary exists. Surfaces the real
                      import numbers (crucially the NEWEST stored event) so a user on a production
                      device — where console logs are invisible — can read them off-screen and copy
                      them to us. Collapsed by default, consistent with the calendar accordion. */}
                  {googleConnected && importDiag ? (
                    <View style={styles.syncPanel}>
                      <Pressable
                        onPress={() => setSyncDetailsExpanded((v) => !v)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: syncDetailsExpanded }}
                        accessibilityLabel={`Last sync details, ${syncDetailsExpanded ? 'collapse' : 'expand'}`}
                        style={styles.syncHeader}>
                        <Muted style={styles.syncHeaderText}>Last sync details</Muted>
                        <Body style={[styles.chevron, syncDetailsExpanded && styles.chevronOpen]}>›</Body>
                      </Pressable>

                      {syncDetailsExpanded
                        ? (() => {
                            const { newestMs, oldestMs } = eventBounds(importDiag);
                            const totalFetched = importDiag.calendars.reduce(
                              (sum, cal) => sum + cal.fetched,
                              0,
                            );
                            const multiCal = importDiag.calendars.length > 1;
                            return (
                              <View style={styles.syncBody}>
                                <Muted style={styles.syncLine}>
                                  {`Last sync: ${formatRelativeAge(importDiag.at)} · ${importDiag.mode}`}
                                </Muted>
                                <Muted style={styles.syncLine}>
                                  {`Newest event: ${newestMs != null ? formatLocalDateTime(newestMs) : 'none'}`}
                                </Muted>
                                <Muted style={styles.syncLine}>
                                  {`Oldest event: ${oldestMs != null ? formatLocalDateTime(oldestMs) : 'none'}`}
                                </Muted>
                                <Muted style={styles.syncLine}>{`Events fetched: ${totalFetched}`}</Muted>
                                <Muted style={styles.syncLine}>
                                  {`Meetings created: ${importDiag.totals.builtMeetings} (new ${importDiag.totals.newMeetings})`}
                                </Muted>
                                <Muted style={styles.syncLine}>
                                  {`Skipped: noStart ${importDiag.drops.noStart} · tooMany ${importDiag.drops.tooMany} · noOtherAttendee ${importDiag.drops.noNonSelfAttendee}`}
                                </Muted>
                                {multiCal
                                  ? importDiag.calendars.map((cal) => {
                                      const last = Date.parse(cal.lastStart);
                                      return (
                                        <Muted key={cal.id} style={styles.syncCalLine}>
                                          {`${cal.id} → fetched ${cal.fetched}, newest ${Number.isNaN(last) ? 'none' : formatLocalDateTime(last)}`}
                                        </Muted>
                                      );
                                    })
                                  : null}
                                <ActionButton
                                  label="Copy details"
                                  kind="secondary"
                                  onPress={() => void copyImportDiag()}
                                  accessibilityLabel="Copy last sync details"
                                />
                              </View>
                            );
                          })()
                        : null}
                    </View>
                  ) : null}

                  {/* Microsoft 365 / Outlook — interest-only for now. */}
                  <View style={styles.providerRow}>
                    <View style={styles.providerText}>
                      <Title style={styles.providerName}>Microsoft 365 / Outlook</Title>
                      <Muted style={styles.rowDesc}>
                        {microsoftInterested ? "You're on the list" : 'Coming soon — tap to register interest'}
                      </Muted>
                    </View>
                    <ActionButton
                      label={microsoftInterested ? 'On the list' : 'Notify me'}
                      kind="secondary"
                      disabled={microsoftInterested}
                      onPress={() => registerInterest('microsoft')}
                      accessibilityLabel="Register interest in Outlook calendar"
                    />
                  </View>
                </>
              ) : null}

              {/* Contacts */}
              <View style={[styles.rowHeader, styles.groupedRow]}>
                <View style={[styles.glyph, { backgroundColor: '#C0714B' }]}>
                  <BrandLogo name="contacts" />
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Contacts</Title>
                  <Muted style={styles.rowDesc}>{contactsMessage}</Muted>
                </View>
                <ActionButton
                  label="Sync"
                  kind="primary"
                  busy={contactsBusy}
                  onPress={() => {
                    void captureEvent('source_connect_started', { source: 'contacts' });
                    startContactsImport();
                  }}
                  accessibilityLabel="Sync your contacts"
                />
              </View>

              {/* Spreadsheet (XLS / CSV / Google Sheets) */}
              <View style={[styles.rowHeader, styles.groupedRow]}>
                <View style={[styles.glyph, { backgroundColor: '#3F8E7D' }]}>
                  <BrandLogo name="spreadsheet" />
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Spreadsheet</Title>
                  <Muted style={styles.rowDesc}>
                    {sheetMessage ??
                      'Upload XLS, CSV, or Google Sheets — name, email, phone, birthday, address, notes'}
                    {' ('}
                    <Text
                      accessibilityRole="link"
                      accessibilityLabel="Get our spreadsheet template"
                      style={styles.templateLink}
                      onPress={() => void Linking.openURL(SPREADSHEET_TEMPLATE_URL)}>
                      template
                    </Text>
                    {')'}
                  </Muted>
                </View>
                <ActionButton
                  label="Import"
                  kind="primary"
                  busy={sheetBusy}
                  onPress={() => void importSpreadsheet()}
                  accessibilityLabel="Import a spreadsheet"
                />
              </View>
            </Card>
          </View>

          {/* 2 — Desktop Import — the native-only Mac desktop-sync logos card only (the individual
              Messages/Mail/WhatsApp rows were removed; those imports run from the desktop app). */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Desktop Import</Eyebrow>

            {/* Desktop app — NATIVE ONLY. Logos-only summary of what the Mac app brings in
                (iMessage, Email, WhatsApp, Facebook, Instagram) plus a compact download-link handoff.
                On web the desktop app has its own Connect & Sync panel, so this is hidden. */}
            {!isWeb ? (
              <Card style={[styles.card, styles.desktopCard]}>
                {/* Leading/header mark: a laptop glyph so the card reads as "this is the Dunbar
                    desktop (Mac) app" before the row of source brand logos below. Tinted with a
                    theme text token so it works in light + dark. */}
                <View style={styles.desktopHeader}>
                  <BrandLogo
                    name="laptop"
                    size={30}
                    color={c.inkSecondary}
                    accessibilityLabel="Dunbar desktop app"
                  />
                </View>
                <View
                  style={styles.logoRow}
                  accessibilityRole="image"
                  accessibilityLabel="Sync iMessage, Email, WhatsApp, Facebook and Instagram from the Dunbar desktop app">
                  {DESKTOP_LOGOS.map((item) => (
                    <View key={item.key} style={[styles.logo, { backgroundColor: item.color }]}>
                      <BrandLogo name={item.logo} size={22} accessibilityLabel="" />
                    </View>
                  ))}
                </View>
                <View style={styles.downloadRow}>
                  <Text
                    accessibilityRole="link"
                    accessibilityLabel="Desktop app download link"
                    style={styles.downloadUrl}
                    onPress={() => void Linking.openURL(DESKTOP_DOWNLOAD_URL)}>
                    {DESKTOP_DOWNLOAD_URL_LABEL}
                  </Text>
                </View>
                <View style={[styles.actions, styles.desktopActions]}>
                  <ActionButton
                    label="Email me the link"
                    kind="secondary"
                    onPress={emailDesktopLink}
                    accessibilityLabel="Email me the desktop download link"
                  />
                  <ActionButton
                    label="Copy link"
                    kind="secondary"
                    onPress={() => void copyDesktopLink()}
                    accessibilityLabel="Copy the desktop download link"
                  />
                </View>
              </Card>
            ) : null}
          </View>

          {/* 3 — Social (bottom). Instagram / Facebook on-phone Meta archive import (Download Your
              Information → Messages, imported as a .zip on this device) plus X (interest-only). */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Social</Eyebrow>
            {META.map(({ target, name, logo, color, url }) => {
              const expanded = metaExpanded[target];
              const message = metaMessage(target);
              return (
                <Card key={target} style={styles.card}>
                  {/* ACCORDION header: the brand logo + name + the "Export your data…" line is
                      tappable and toggles the buttons + guidance below. Collapsed by default; IG and
                      FB expand/collapse independently. */}
                  <Pressable
                    onPress={() => setMetaExpanded((prev) => ({ ...prev, [target]: !prev[target] }))}
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    accessibilityLabel={`${name}, ${expanded ? 'collapse' : 'expand'}`}
                    style={styles.rowHeader}>
                    <View style={[styles.glyph, { backgroundColor: color }]}>
                      <BrandLogo name={logo} />
                    </View>
                    <View style={styles.rowText}>
                      <Title style={styles.rowName}>{name}</Title>
                      {message ? (
                        <Muted style={styles.rowDesc}>{message}</Muted>
                      ) : (
                        <>
                          <Muted style={styles.rowDesc}>Export your data and import to Dunbar</Muted>
                          <Muted style={styles.metaNote}>(Note - Easier on desktop app)</Muted>
                        </>
                      )}
                    </View>
                    <Body style={[styles.chevron, expanded && styles.chevronOpen]}>›</Body>
                  </Pressable>

                  {expanded ? (
                    <>
                      <View style={styles.actions}>
                        <ActionButton
                          label="Request your data"
                          kind="secondary"
                          onPress={() => void Linking.openURL(url)}
                          accessibilityLabel={`Request your ${name} data`}
                        />
                        <ActionButton
                          label="Import the ZIP"
                          kind="primary"
                          busy={metaBusy(target)}
                          onPress={() => {
                            void captureEvent('source_connect_started', { source: 'meta' });
                            startMetaImport(target);
                          }}
                          accessibilityLabel={`Import your ${name} ZIP`}
                        />
                      </View>
                      <Muted style={styles.hint}>
                        In {name}: Download your information → Messages. Choose{' '}
                        <Muted style={styles.hintStrong}>JSON</Muted> format (not HTML) and set the
                        date range to <Muted style={styles.hintStrong}>All time</Muted> — this gives
                        Dunbar your full history and accurate last-contact dates. It arrives by email
                        in a few hours — then come back and import the .zip.
                      </Muted>
                    </>
                  ) : null}
                </Card>
              );
            })}
            {/* X — interest-only. */}
            <Card style={styles.card}>
              <View style={styles.rowHeader}>
                <View style={[styles.glyph, { backgroundColor: '#111111' }]}>
                  <BrandLogo name="x" />
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>X</Title>
                  <Muted style={styles.rowDesc}>
                    {xInterested ? "You're on the list — we'll let you know" : 'Coming soon — tap to register interest'}
                  </Muted>
                </View>
                <ActionButton
                  label={xInterested ? 'On the list' : 'Notify me'}
                  kind="secondary"
                  disabled={xInterested}
                  onPress={() => registerInterest('x')}
                  accessibilityLabel="Register interest in X"
                />
              </View>
            </Card>
          </View>

          <View style={styles.notes}>
            {/* Deliberately NOT "everything you connect stays on your device": connected-source
                data lands in `people` and the event tables, and `readLocalSnapshot` selects all of
                it, so it rides the ordinary snapshot sync to a paired Mac. This is the same claim
                Settings ▸ Privacy ▸ On-device data makes two screens away (PRIVACY_SUB_PHONE) —
                device-to-device over the LAN, no server — and the two must not disagree. */}
            <Muted style={styles.note}>
              What you connect lives on your device. Pair a Mac and it syncs directly between the
              two over your own network, with no server in between.
            </Muted>
            <Muted style={styles.note}>Add more connections anytime in Settings.</Muted>
          </View>
        </View>

        <View style={styles.footerSpacer} />
      </Screen>

      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.md }]}>
        <Button
          label={isFirstRun ? 'See my circles' : 'Done'}
          onPress={() => {
            if (isFirstRun) void finishOnboarding();
            else router.back();
          }}
        />
      </View>

      <CalendarConnectedMenu
        visible={showCalMenu}
        onAddAnother={() => {
          setShowCalMenu(false);
          void startCalendarOAuth();
        }}
        onRefresh={() => {
          setShowCalMenu(false);
          void startCalendarOAuth();
        }}
        onDisconnect={() => {
          setShowCalMenu(false);
          setShowCalDisconnect(true);
        }}
        onCancel={() => setShowCalMenu(false)}
      />

      <DisconnectCalendarDialog
        visible={showCalDisconnect}
        onDisconnect={handleDisconnectCalendar}
        onCancel={() => setShowCalDisconnect(false)}
      />

      {/* One-time email-client picker for "Email me the link" (hidden until the first email is sent
          with no client chosen yet). Rendered once from the host, mirroring the other screens. */}
      {emailClientPicker}
    </View>
  );
}

function ActionButton({
  label,
  kind,
  busy,
  disabled,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  kind: 'primary' | 'secondary';
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isBlocked = Boolean(busy) || Boolean(disabled);
  return (
    <Pressable
      onPress={isBlocked ? undefined : onPress}
      disabled={isBlocked}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: isBlocked }}
      style={[styles.actionPill, kind === 'primary' ? styles.actionPrimary : styles.actionSecondary]}>
      {busy ? (
        <ActivityIndicator size="small" color={kind === 'primary' ? c.white : c.muted} />
      ) : (
        <Text
          style={[
            styles.actionText,
            kind === 'primary' ? styles.actionTextPrimary : styles.actionTextSecondary,
          ]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    // Bare full-bleed placeholder shown during the desktop first-run handoff. Matches the app
    // background so nothing visible flashes before the Electron Connect & Sync overlay opens.
    handoffPlaceholder: {
      flex: 1,
      backgroundColor: c.bg,
    },
    content: {
      flexGrow: 1,
    },
    top: {
      gap: Spacing.md,
    },
    headline: {
      marginTop: Spacing.xs,
    },
    seeCircles: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: Spacing.sm,
      padding: 14,
      borderRadius: Radius.lg,
      backgroundColor: c.sage,
    },
    seeCirclesText: {
      flex: 1,
      gap: 2,
    },
    seeCirclesTitle: {
      fontSize: 15,
      color: c.sageInk,
    },
    seeCirclesSub: {
      fontSize: 12.5,
      lineHeight: 17,
      color: c.sageInk,
    },
    seeCirclesArrow: {
      color: c.sageInk,
      fontSize: 20,
      fontWeight: '700',
    },
    section: {
      marginTop: Spacing.sm,
    },
    sectionLabel: {
      marginBottom: 8,
    },
    card: {
      paddingVertical: 14,
      paddingHorizontal: 14,
      gap: 10,
      marginBottom: 10,
    },
    // Native desktop-sync card: center EVERY child (laptop header, brand-logos row, download URL, and
    // the button block) so the whole card reads as one centered column, consistent with the already-
    // centered laptop icon. Only this card gets centered — the shared `card` style is left untouched so
    // the Calendar/Contacts/Social cards keep their left-aligned row layout.
    desktopCard: {
      alignItems: 'center',
    },
    // Leading header mark on the native desktop-sync card — laptop glyph centered above the row of
    // source brand logos so the card reads as "this is the desktop app".
    desktopHeader: {
      alignItems: 'center',
      marginBottom: 2,
    },
    logoRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      flexWrap: 'wrap',
    },
    logo: {
      width: 40,
      height: 40,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    downloadRow: {
      marginTop: 2,
    },
    downloadUrl: {
      color: c.accent,
      fontWeight: '600',
      fontSize: 13.5,
      textAlign: 'center',
    },
    hint: {
      fontSize: 12,
      lineHeight: 17,
    },
    hintStrong: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '700',
      color: c.ink,
    },
    rowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    // Divider for the 2nd+ source grouped inside the single Calendar/Contacts/Spreadsheet card —
    // mirrors the `providerRow` top-border separator used between calendar providers.
    groupedRow: {
      paddingTop: 12,
      marginTop: 4,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    // Calendar accordion disclosure indicator — a `›` glyph rotated 90° when expanded, mirroring the
    // ClosenessByCircle folder chevron so the expand/collapse affordance is visually consistent.
    chevron: {
      fontSize: 20,
      marginTop: -1,
      color: c.faint,
    },
    chevronOpen: {
      transform: [{ rotate: '90deg' }],
    },
    rowName: {
      fontSize: 15,
    },
    rowDesc: {
      fontSize: 12,
    },
    // The "(Note - Easier on desktop app)" line under the Social row copy — its own line, slightly
    // smaller/fainter than the main sentence so it reads as a secondary aside.
    metaNote: {
      fontSize: 11,
      color: c.faint,
    },
    providerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingTop: 12,
      marginTop: 4,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    // "Last sync details" diagnostic panel — sits under the Google Calendar row, separated by the
    // same top-border divider as the provider rows so it reads as part of the calendar section.
    syncPanel: {
      paddingTop: 12,
      marginTop: 4,
      borderTopWidth: 1,
      borderTopColor: c.border,
      gap: 8,
    },
    syncHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    syncHeaderText: {
      flex: 1,
      fontSize: 12.5,
      fontWeight: '600',
      color: c.ink,
    },
    syncBody: {
      gap: 4,
    },
    syncLine: {
      fontSize: 12,
      lineHeight: 17,
    },
    syncCalLine: {
      fontSize: 11,
      lineHeight: 16,
      color: c.faint,
    },
    providerText: {
      flex: 1,
      gap: 2,
    },
    providerName: {
      fontSize: 14,
    },
    templateLink: {
      color: c.accent,
      fontWeight: '600',
    },
    glyph: {
      width: 38,
      height: 38,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actions: {
      flexDirection: 'row',
      gap: 8,
    },
    // The centered desktop card would otherwise shrink the actions row to its content width (via the
    // card's `alignItems: 'center'`); stretch it back to full width so the two `flex: 1` download
    // buttons stay full-bleed and evenly balanced (i.e. centered) beneath the centered logos + URL.
    desktopActions: {
      alignSelf: 'stretch',
    },
    actionPill: {
      flex: 1,
      minHeight: 38,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: Radius.pill,
    },
    actionPrimary: {
      backgroundColor: c.accent,
    },
    actionSecondary: {
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    actionText: {
      fontSize: 12.5,
      fontWeight: '600',
    },
    actionTextPrimary: {
      color: c.white,
    },
    actionTextSecondary: {
      color: c.muted,
    },
    notes: {
      gap: Spacing.xs,
      marginTop: Spacing.lg,
    },
    note: {
      fontSize: 13,
    },
    footerSpacer: {
      height: 72,
    },
    footer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.md,
      backgroundColor: c.bg,
      borderTopWidth: 1,
      borderTopColor: c.border,
      shadowColor: '#000',
      shadowOpacity: 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: -3 },
    },
  });
