/// <reference types="jest" />
import { Linking, Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { BRAND_MARKS } from '@/constants/brand-logos';

import ConnectSources from './connect-sources';

// The theme hook reaches the SQLite-backed db at load time; stub it to the no-db path so the screen
// renders in isolation. Hoisted above imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockEntry: string | undefined;
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ entry: mockEntry }),
  useRouter: () => ({ push: mockPush, back: mockBack, replace: mockReplace }),
}));

// OAuth plumbing (Google Calendar): keep the redirect helper + auth-request hook inert so the
// screen mounts without touching the network or native browser. `useAuthRequest` returns a truthy
// request (so the connect flow can prompt) and a captured prompt spy; the response stays null so no
// token exchange runs during these render/press tests.
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));

// Clipboard is a native module; stub the one call the desktop "Copy link" action makes so the
// download-link handoff can be exercised without touching the real clipboard.
const mockSetStringAsync = jest.fn().mockResolvedValue(true);
jest.mock('expo-clipboard', () => ({ setStringAsync: (...a: unknown[]) => mockSetStringAsync(...a) }));
const mockCalPrompt = jest.fn();
// Capture the auth-request config so the offline-access params can be asserted.
let capturedAuthConfig: Record<string, unknown> | undefined;
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'dunbar://redirect',
  useAuthRequest: (config: Record<string, unknown>) => {
    capturedAuthConfig = config;
    return [{ codeVerifier: 'verifier' }, null, mockCalPrompt];
  },
  exchangeCodeAsync: jest.fn(),
  refreshAsync: jest.fn(),
}));

const mockStartContactsImport = jest.fn();
const contactsState = { status: 'idle', fraction: 0, imported: 0, unavailable: false };
// `rescoreInBackground` is pulled in transitively by the Google-Calendar success path
// (`importAndRecordGoogleCalendar`), so it stays mocked even though the screen no longer calls it.
jest.mock('@/lib/scoring', () => ({
  startContactsImport: (...args: unknown[]) => mockStartContactsImport(...args),
  useContactsImport: () => contactsState,
  rescoreInBackground: jest.fn(),
}));
// Contacts permission probe read before the soft-ask. Defaults to already-granted so the plain
// "Sync runs the importer" tests skip the priming sheet; the priming test overrides it to an
// undetermined permission (not granted, not permanently denied) to force the soft-ask.
const mockGetContactsAccess = jest.fn();
jest.mock('@/lib/contacts', () => ({
  getContactsAccess: (...a: unknown[]) => mockGetContactsAccess(...a),
}));
// The Google-Calendar success path (`importAndRecordGoogleCalendar`) calls `notifyImportComplete`;
// keep it inert so the desktop-bridge success tests don't touch the real resort/DB.
jest.mock('@/lib/circle-resort', () => ({ notifyImportComplete: jest.fn() }));

// Calendar libs: report idle state and no-op the imports so the calendar rows render cleanly.
const mockStartCalendarImport = jest.fn();
jest.mock('@/lib/calendar-sync', () => ({
  useCalendarSync: () => ({ status: 'idle', fraction: 0, imported: 0, unavailable: false }),
  startCalendarImport: (...args: unknown[]) => mockStartCalendarImport(...args),
  registerCalendarSyncTask: jest.fn(),
}));
// Offline auto-sync helpers pulled in by the connect flow — keep inert here.
jest.mock('@/lib/calendar-google-sync', () => ({
  clearCalendarReauthNeeded: jest.fn(),
  CAL_GOOGLE_REAUTH_SETTING_KEY: 'cal_google_reauth_needed',
  parseCalendarReauthEmails: () => [],
}));
const mockSaveCalendarRefreshToken = jest.fn();
jest.mock('@/lib/calendar-tokens', () => ({
  saveCalendarRefreshToken: (...a: unknown[]) => mockSaveCalendarRefreshToken(...a),
  clearCalendarRefreshTokens: jest.fn(),
}));
const mockImportGoogleCalendar = jest.fn();
jest.mock('@/lib/google-calendar', () => ({
  importGoogleCalendar: (...a: unknown[]) => mockImportGoogleCalendar(...a),
  CAL_IMPORT_DIAG_KEY: 'cal_last_import_diag',
}));
jest.mock('@/lib/google-oauth', () => ({
  GOOGLE_CALENDAR_CLIENT: { clientId: 'cid', reversedClientId: 'rid', scopes: ['s'] },
  GOOGLE_DISCOVERY: {},
}));
// parseCalendarAccounts drives the connected/disconnected state of the Google row; a controllable
// mock lets specific tests present a CONNECTED account (so the "Last sync details" panel renders).
const mockParseCalendarAccounts = jest.fn(
  (..._a: unknown[]) => [] as { email: string; message?: string }[],
);
jest.mock('@/lib/calendar-accounts', () => ({
  parseCalendarAccounts: (...a: unknown[]) => mockParseCalendarAccounts(...a),
  calendarAccountsSubtitle: () => undefined,
  addOrUpdateCalendarAccount: jest.fn(() => []),
  serializeCalendarAccounts: () => '',
}));

const mockRecordInterest = jest.fn();
jest.mock('@/lib/interest', () => ({ recordInterest: (...args: unknown[]) => mockRecordInterest(...args) }));

// Analytics is best-effort; mock it so the activation-funnel events fired from this
// hub can be asserted without a real network capture.
jest.mock('@/lib/analytics', () => ({
  captureEvent: jest.fn(),
  trackAddFriendCtaPressed: jest.fn(),
}));
import { captureEvent, trackAddFriendCtaPressed } from '@/lib/analytics';
const mockedCaptureEvent = captureEvent as jest.MockedFunction<typeof captureEvent>;
const mockedTrackAddFriendCtaPressed = trackAddFriendCtaPressed as jest.MockedFunction<
  typeof trackAddFriendCtaPressed
>;

// First-run finish path: persist `onboarding_complete` + re-arm the daily nudge. Capture the
// setting write so the finish path can be asserted; keep the rest of the repository real (no-db).
const mockSetSetting = jest.fn();
// getSetting is read async by the "Last sync details" panel effect; a controllable mock lets a
// test return a stored diagnostic JSON so the panel renders the real numbers.
const mockGetSetting = jest.fn().mockResolvedValue(undefined);
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  disconnectCalendar: jest.fn(),
}));
jest.mock('@/lib/notifications', () => ({ syncDailyNudgeFromSettings: jest.fn() }));

jest.mock('@/hooks/use-dunbar-data', () => ({ useSetting: () => undefined }));
jest.mock('@/hooks/use-success-toast', () => ({ showSuccessToast: jest.fn() }));

// "Email me the link" routes through the shared preferred-email-client composer. Capture the compose
// call and render an inert picker so the desktop-download email handoff can be asserted without the
// real EmailClientPicker sheet / native mail composer.
const mockComposeEmail = jest.fn().mockResolvedValue({ outcome: 'opened', client: 'apple' });
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

// Desktop handoff bridge: capture the guest→host "open Connect & Sync overlay" request so the
// first-run desktop reroute can be asserted without a real Electron shell / window global.
const mockRequestOpenConnectSync = jest.fn();
jest.mock('@/components/DesktopNavBridge', () => ({
  requestOpenConnectSync: (...args: unknown[]) => mockRequestOpenConnectSync(...args),
}));

// Overlay menus are irrelevant to these assertions; render nothing.
jest.mock('@/components/CalendarConnectedMenu', () => ({ CalendarConnectedMenu: () => null }));
jest.mock('@/components/DisconnectCalendarDialog', () => ({ DisconnectCalendarDialog: () => null }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

/** Force the platform for a test, casting past the readonly-ish `Platform.OS` type. */
function setPlatform(os: 'ios' | 'web') {
  (Platform as unknown as { OS: string }).OS = os;
}

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>);
  });
  return tree;
}

/** Find the accessible button by its exact accessibilityLabel. */
function button(tree: TestRenderer.ReactTestRenderer, label: string) {
  return tree.root.find(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  );
}

/** Concatenate the visible text under a test instance. */
function textOf(instance: TestRenderer.ReactTestInstance): string {
  return instance.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

/** Find the accessible button whose rendered text matches (for label-derived names like "Done"). */
function buttonByText(tree: TestRenderer.ReactTestRenderer, text: string) {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button')
    .find((b) => textOf(b).includes(text))!;
}

/** The Calendar sub-section header is an accordion; press it to reveal its provider rows. */
function expandCalendar(tree: TestRenderer.ReactTestRenderer) {
  act(() => {
    button(tree, 'Calendar, expand').props.onPress();
  });
}

/** The "Last sync details" diagnostic block is collapsed by default; press its header to reveal
 *  the numbers + Copy button. */
function expandSyncDetails(tree: TestRenderer.ReactTestRenderer) {
  act(() => {
    button(tree, 'Last sync details, expand').props.onPress();
  });
}

// A stored last-import diagnostic with a NEWEST event in Oct 2022 — the exact shape
// `importGoogleCalendar` persists under `CAL_IMPORT_DIAG_KEY`.
const IMPORT_DIAG = {
  at: new Date().toISOString(),
  mode: 'full-backfill' as const,
  timeMin: '2016-01-01T00:00:00.000Z',
  timeMax: '2027-01-01T00:00:00.000Z',
  calendars: [
    {
      id: 'me@example.com',
      fetched: 120,
      firstStart: '2019-01-01T10:00:00.000Z',
      lastStart: '2022-10-05T15:00:00.000Z',
    },
  ],
  totals: { builtMeetings: 7, newMeetings: 3, affectedPeople: 4 },
  drops: { noStart: 2, tooMany: 5, noNonSelfAttendee: 1 },
};

/** Render with a CONNECTED Google account and a stored diagnostic, flushing the async read. */
async function renderWithDiag(): Promise<TestRenderer.ReactTestRenderer> {
  mockParseCalendarAccounts.mockReturnValue([{ email: 'me@example.com' }]);
  mockGetSetting.mockResolvedValue(JSON.stringify(IMPORT_DIAG));
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ConnectSources />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

describe('ConnectSources', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockBack.mockClear();
    mockReplace.mockClear();
    mockStartContactsImport.mockClear();
    mockStartCalendarImport.mockClear();
    mockCalPrompt.mockClear();
    mockRecordInterest.mockClear();
    mockSetStringAsync.mockClear();
    mockComposeEmail.mockClear();
    mockSetSetting.mockClear();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockParseCalendarAccounts.mockReset().mockReturnValue([]);
    mockRequestOpenConnectSync.mockClear();
    mockSaveCalendarRefreshToken.mockClear();
    mockImportGoogleCalendar.mockReset();
    mockGetContactsAccess.mockReset().mockResolvedValue({ granted: true });
    mockedCaptureEvent.mockClear();
    mockedTrackAddFriendCtaPressed.mockClear();
    mockEntry = undefined;
    setPlatform('ios');
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    setPlatform('ios');
    // The desktop bridge is installed on `window` per-test; clear it so it never leaks into the
    // mobile/native tests (which assert the `expo-auth-session` prompt path instead).
    delete (window as unknown as { __dunbarDesktop?: unknown }).__dunbarDesktop;
    jest.restoreAllMocks();
  });

  it('should render the on-phone source groups (Calendar & Contacts + Desktop Import)', () => {
    const tree = render(<ConnectSources />);
    // The Calendar sub-section is an accordion (collapsed by default), so expand it to reveal the
    // Google Calendar provider row before asserting the full set of groups.
    expandCalendar(tree);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Contacts');
    expect(json).toContain('Calendar');
    expect(json).toContain('Google Calendar');
    expect(json).toContain('Desktop Import');
  });

  it('should NOT render the on-phone Spreadsheet import row (moved to desktop)', () => {
    const tree = render(<ConnectSources />);

    // Spreadsheet is now a desktop-only source (a logo in the Desktop Import card), so the on-phone
    // import control and its template link must be gone.
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Import a spreadsheet')).toHaveLength(0);
    expect(
      tree.root.findAll((n) => n.props.accessibilityLabel === 'Get our spreadsheet template'),
    ).toHaveLength(0);
  });

  it('should NOT render the on-phone Social section (Instagram / Facebook / X moved to desktop)', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // The whole "Social" section was removed; none of its accordions or the X interest control exist.
    expect(json).not.toContain('Social');
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Instagram, expand')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Facebook, expand')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Register interest in X')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Import your Instagram ZIP')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Import your Facebook ZIP')).toHaveLength(0);
  });

  it('should request Google offline access (refresh token) via access_type=offline + prompt=consent', () => {
    render(<ConnectSources />);

    const extraParams = capturedAuthConfig?.extraParams as Record<string, string> | undefined;

    expect(extraParams?.access_type).toBe('offline');
    expect(extraParams?.prompt).toContain('consent');
  });

  it('should collapse the Calendar provider rows by default and reveal them when the header is tapped', () => {
    const tree = render(<ConnectSources />);

    // Collapsed by default: the Calendar header is present but its provider rows are hidden.
    const header = button(tree, 'Calendar, expand');
    expect(header.props.accessibilityState).toEqual({ expanded: false });
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Sync your iPhone calendar')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Connect Google Calendar')).toHaveLength(0);
    expect(
      tree.root.findAll((n) => n.props.accessibilityLabel === 'Register interest in Outlook calendar'),
    ).toHaveLength(0);

    // Tapping the header expands it and the provider rows (with their own a11y labels) appear.
    expandCalendar(tree);

    expect(button(tree, 'Calendar, collapse').props.accessibilityState).toEqual({ expanded: true });
    expect(button(tree, 'Sync your iPhone calendar')).toBeTruthy();
    expect(button(tree, 'Connect Google Calendar')).toBeTruthy();
    expect(button(tree, 'Register interest in Outlook calendar')).toBeTruthy();
  });

  it('should collapse the Calendar provider rows again when the header is tapped twice', () => {
    const tree = render(<ConnectSources />);

    expandCalendar(tree);
    expect(button(tree, 'Sync your iPhone calendar')).toBeTruthy();

    act(() => {
      button(tree, 'Calendar, collapse').props.onPress();
    });

    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Sync your iPhone calendar')).toHaveLength(0);
    expect(button(tree, 'Calendar, expand').props.accessibilityState).toEqual({ expanded: false });
  });

  it('should keep Contacts visible regardless of the Calendar accordion state', () => {
    const tree = render(<ConnectSources />);

    // Collapsed Calendar must not hide the sibling Contacts control.
    expect(button(tree, 'Sync your contacts')).toBeTruthy();
  });

  it('should group Calendar and Contacts in the top card under the "Bulk" heading', () => {
    const tree = render(<ConnectSources />);
    // The iPhone calendar control lives inside the (collapsed-by-default) Calendar accordion.
    expandCalendar(tree);
    const json = JSON.stringify(tree.toJSON());

    // The two bulk-import sources share a single card under the "Bulk" heading, and each keeps its
    // own control (iPhone/Google calendar sync, Contacts sync).
    expect(json).toContain('Bulk');
    expect(button(tree, 'Sync your iPhone calendar')).toBeTruthy();
    expect(button(tree, 'Sync your contacts')).toBeTruthy();
  });

  it('should render the "+ Friend" CTA under the intro and open the new-contact flow when pressed', () => {
    const tree = render(<ConnectSources />);

    const cta = buttonByText(tree, '+ Friend');
    expect(cta).toBeTruthy();

    act(() => {
      cta.props.onPress();
    });

    // The tap is measured as an intent (so backing out of the form is still counted)
    // and then routes to the shared new-contact flow.
    expect(mockedTrackAddFriendCtaPressed).toHaveBeenCalledWith('onboarding_connect');
    expect(mockPush).toHaveBeenCalledWith('/new-contact');
  });

  it('should render the "Desktop Import" section as the logos card only (no Messages/Mail/WhatsApp rows)', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // Only the native desktop-sync logos card (with its accessible summary + download affordances)
    // remains under the heading — no per-source import rows.
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Set up Messages import')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Set up WhatsApp import')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Register interest in Outlook mail')).toHaveLength(
      0,
    );
    expect(json).toContain(
      'Sync iMessage, Email, WhatsApp, Facebook, Instagram, X and Spreadsheet from the Dunbar desktop app',
    );
    // Router must no longer be able to push either helper route from this screen.
    expect(mockPush).not.toHaveBeenCalledWith('/onboarding/messages-helper');
    expect(mockPush).not.toHaveBeenCalledWith('/onboarding/whatsapp-helper');
  });

  it('should surface every desktop source as a brand logo on the desktop-sync card (native)', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // The logos-only card surfaces the brand marks (iMessage, Email, and now the desktop-only X and
    // Spreadsheet) as vendored SVG logos plus its accessible summary. The marks render as
    // react-native-svg <Path> nodes, so assert on the vendored path data.
    expect(json).toContain('Desktop Import');
    expect(json).toContain(
      'Sync iMessage, Email, WhatsApp, Facebook, Instagram, X and Spreadsheet from the Dunbar desktop app',
    );
    expect(json).toContain(BRAND_MARKS.imessage.path);
    expect(json).toContain(BRAND_MARKS.email.path);
    expect(json).toContain(BRAND_MARKS.x.path);
    expect(json).toContain(BRAND_MARKS.spreadsheet.path);
  });

  it('should render a leading laptop icon on the desktop-sync card to signal the desktop app (native)', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // The card leads with the laptop system glyph (vendored single-path mark) so it reads as "this
    // is the Dunbar desktop app". Assert both the vendored path data and its accessible label.
    const laptop = tree.root.find(
      (n) => n.props.accessibilityRole === 'image' && n.props.accessibilityLabel === 'Dunbar desktop app',
    );

    expect(json).toContain(BRAND_MARKS.laptop.path);
    expect(laptop).toBeTruthy();
  });

  it('should keep the desktop-sync laptop icon native-only (hidden on web)', () => {
    setPlatform('web');

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // The laptop icon lives inside the native-only desktop-sync card, so it is absent on web where
    // the desktop app has its own Connect & Sync panel.
    expect(json).not.toContain(BRAND_MARKS.laptop.path);
  });

  it('should NOT render the removed verbose desktop-sync instructional block', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).not.toContain('Desktop sync');
    expect(json).not.toContain('reads your Mac locally');
    expect(json).not.toContain('Prefer the command line');
    expect(json).not.toContain('Terminal helper');
    expect(json).not.toContain('Camera');
    expect(json).not.toContain('same Wi-Fi');
  });

  it('should open the actual desktop download web page (not a mailto) when the short URL is tapped', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('thedunbar.app/desktop');

    // The readable short URL is a normal external link now — tapping it opens the download page,
    // NOT an email composer.
    const link = tree.root.find(
      (node) =>
        node.props.accessibilityRole === 'link' &&
        node.props.accessibilityLabel === 'Desktop app download link',
    );
    act(() => {
      link.props.onPress();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('https://thedunbar.app/desktop');
    expect(Linking.openURL).not.toHaveBeenCalledWith(expect.stringContaining('mailto:'));
  });

  it('should compose the desktop link through the preferred email client when "Email me the link" is pressed', () => {
    const tree = render(<ConnectSources />);

    act(() => {
      button(tree, 'Email me the desktop download link').props.onPress();
    });

    // Routes through the shared preferred-email-client composer (which opens the one-time picker when
    // no client is chosen yet) — never a raw mailto: handoff.
    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: '',
      subject: 'Dunbar for Mac',
      body: 'Download the Dunbar desktop app: https://thedunbar.app/desktop',
    });
    expect(Linking.openURL).not.toHaveBeenCalledWith(expect.stringContaining('mailto:'));
  });

  it('should copy the desktop download URL to the clipboard', async () => {
    const tree = render(<ConnectSources />);

    await act(async () => {
      button(tree, 'Copy the desktop download link').props.onPress();
    });

    expect(mockSetStringAsync).toHaveBeenCalledWith('https://thedunbar.app/desktop');
  });

  it('should keep the desktop download affordance native-only (hidden on web)', () => {
    setPlatform('web');

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // On web the desktop app has its own Connect & Sync panel, so the download-link handoff is hidden
    // while the connections hub itself still renders.
    expect(json).not.toContain('thedunbar.app/desktop');
    expect(json).toContain('Desktop Import');
    expect(json).toContain('Every connection in');
  });

  it('should reuse the contacts importer when the Contacts row is synced (permission already granted)', async () => {
    const tree = render(<ConnectSources />);

    await act(async () => {
      button(tree, 'Sync your contacts').props.onPress();
    });

    // Already-granted → no soft-ask; the importer runs directly.
    expect(mockStartContactsImport).toHaveBeenCalledTimes(1);
  });

  it('should reuse the on-device calendar importer for the iPhone row (no delegation)', () => {
    const tree = render(<ConnectSources />);
    expandCalendar(tree);

    act(() => {
      button(tree, 'Sync your iPhone calendar').props.onPress();
    });

    expect(mockStartCalendarImport).toHaveBeenCalledTimes(1);
  });

  it('should start the Google Calendar OAuth prompt when the Google row is connected', () => {
    const tree = render(<ConnectSources />);
    expandCalendar(tree);

    act(() => {
      button(tree, 'Connect Google Calendar').props.onPress();
    });

    expect(mockCalPrompt).toHaveBeenCalledTimes(1);
  });

  // --- DESKTOP Google Calendar bridge ---------------------------------------------------------------
  // On the Electron desktop shell the mobile `expo-auth-session` prompt can't run inside the <webview>,
  // so the connect handler routes through `window.__dunbarDesktop.connectGoogleCalendar()` and feeds
  // the returned tokens into the SAME success path as mobile.

  /** Install the desktop shell's Google Calendar OAuth bridge on `window` for one test. */
  function installDesktopGcalBridge(result: unknown): jest.Mock {
    const connect = jest.fn().mockResolvedValue(result);
    (window as unknown as { __dunbarDesktop?: unknown }).__dunbarDesktop = {
      connectGoogleCalendar: connect,
    };
    return connect;
  }

  it('should connect Google Calendar via the desktop bridge and run the shared success path when it resolves with tokens', async () => {
    setPlatform('web');
    mockEntry = 'settings';
    const connect = installDesktopGcalBridge({
      ok: true,
      accessToken: 'access-tok',
      refreshToken: 'refresh-tok',
      expiresIn: 3600,
    });
    mockImportGoogleCalendar.mockResolvedValue({ newMeetings: 3, people: 3, email: 'me@example.com' });

    const tree = render(<ConnectSources />);
    expandCalendar(tree);
    await act(async () => {
      button(tree, 'Connect Google Calendar').props.onPress();
    });
    await act(async () => {});
    const json = JSON.stringify(tree.toJSON());

    // The desktop bridge ran (not the native OAuth prompt), the access token flowed into the shared
    // import, the refresh token was persisted for background sync, and the same success copy shows.
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mockCalPrompt).not.toHaveBeenCalled();
    expect(mockImportGoogleCalendar).toHaveBeenCalledWith('access-tok', expect.any(Function));
    expect(mockSaveCalendarRefreshToken).toHaveBeenCalledWith('me@example.com', 'refresh-tok');
    expect(json).toContain('Sorted 3 people from your meetings');
  });

  it('should show the zero-contacts success copy on desktop when the import brings in no new people', async () => {
    setPlatform('web');
    mockEntry = 'settings';
    installDesktopGcalBridge({ ok: true, accessToken: 'access-tok', refreshToken: 'refresh-tok' });
    mockImportGoogleCalendar.mockResolvedValue({ newMeetings: 0, people: 0, email: 'me@example.com' });

    const tree = render(<ConnectSources />);
    expandCalendar(tree);
    await act(async () => {
      button(tree, 'Connect Google Calendar').props.onPress();
    });
    await act(async () => {});
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Connected — no new meeting contacts');
  });

  it('should still import on desktop when the bridge omits a refresh token (graceful, nothing persisted)', async () => {
    setPlatform('web');
    mockEntry = 'settings';
    installDesktopGcalBridge({ ok: true, accessToken: 'access-tok' });
    mockImportGoogleCalendar.mockResolvedValue({ newMeetings: 2, people: 2, email: 'me@example.com' });

    const tree = render(<ConnectSources />);
    expandCalendar(tree);
    await act(async () => {
      button(tree, 'Connect Google Calendar').props.onPress();
    });
    await act(async () => {});

    // A missing refresh token still imports with the access token; no token is persisted.
    expect(mockImportGoogleCalendar).toHaveBeenCalledWith('access-tok', expect.any(Function));
    expect(mockSaveCalendarRefreshToken).not.toHaveBeenCalled();
  });

  it('should surface a graceful retry message and skip the import when the desktop bridge reports a cancel/error', async () => {
    setPlatform('web');
    mockEntry = 'settings';
    const connect = installDesktopGcalBridge({ ok: false, error: 'user_cancelled' });

    const tree = render(<ConnectSources />);
    expandCalendar(tree);
    await act(async () => {
      button(tree, 'Connect Google Calendar').props.onPress();
    });
    const json = JSON.stringify(tree.toJSON());

    // A cancel/deny/timeout/error is a graceful no-op: the tile resets to its idle "tap to retry"
    // state, the import + persist never run, and the row stays in its first-connect state (no crash).
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mockImportGoogleCalendar).not.toHaveBeenCalled();
    expect(mockSaveCalendarRefreshToken).not.toHaveBeenCalled();
    expect(mockCalPrompt).not.toHaveBeenCalled();
    expect(json).toContain("Couldn't connect — tap to retry");
    expect(button(tree, 'Connect Google Calendar')).toBeTruthy();
  });

  it('should register interest and open the interest screen for the Outlook calendar row', () => {
    const tree = render(<ConnectSources />);
    expandCalendar(tree);

    act(() => {
      button(tree, 'Register interest in Outlook calendar').props.onPress();
    });

    expect(mockRecordInterest).toHaveBeenCalledWith('microsoft');
    expect(mockRecordInterest).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/onboarding/interest',
      params: { source: 'microsoft' },
    });
  });

  it('should expose accessible action buttons with roles and labels (a11y)', () => {
    const tree = render(<ConnectSources />);
    // The calendar provider controls are inside the Calendar accordion; expand it so their labels
    // present alongside the always-visible Contacts control.
    expandCalendar(tree);

    for (const label of [
      'Sync your contacts',
      'Sync your iPhone calendar',
      'Connect Google Calendar',
      'Register interest in Outlook calendar',
    ]) {
      const b = button(tree, label);
      expect(b.props.accessibilityRole).toBe('button');
      expect(b.props.accessibilityLabel).toBe(label);
    }
  });

  it('should show the phone-first "Bring every conversation into one place." headline on native', () => {
    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Bring every conversation into');
    expect(json).toContain('Connect sources');
    // The desktop connections framing must NOT appear on native.
    expect(json).not.toContain('Every connection in');
    expect(json).not.toContain('Connections');
  });

  it('should reframe the intro as the "Connections" view on desktop web', () => {
    setPlatform('web');

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // On desktop this consolidated screen IS the connections view, so the
    // phone-first "conversation" headline is replaced by the connections framing.
    expect(json).toContain('Every connection in');
    expect(json).toContain('Connections');
    expect(json).not.toContain('Bring every conversation into');
  });

  it('should close back to Settings when Done is pressed', () => {
    mockEntry = 'settings';

    const tree = render(<ConnectSources />);
    const done = buttonByText(tree, 'Done');
    act(() => {
      done.props.onPress();
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('should complete onboarding and land in Circles from the first-run footer (all platforms)', async () => {
    mockEntry = 'onboarding';

    const tree = render(<ConnectSources />);
    const seeCircles = buttonByText(tree, 'See my circles');
    await act(async () => {
      seeCircles.props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '1');
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/circles');
  });

  it('should hand off to the desktop overlay, suppress the hub and complete onboarding on first-run desktop', () => {
    setPlatform('web');
    mockEntry = 'onboarding';

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    // Handoff fired + onboarding completed…
    expect(mockRequestOpenConnectSync).toHaveBeenCalledTimes(1);
    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '1');
    // …and the RN connect hub is NOT rendered (bare placeholder), so it can't flash before the
    // Electron Connect & Sync overlay opens.
    expect(json).not.toContain('Every connection in');
    expect(json).not.toContain('Desktop Import');
  });

  it('should still render the full hub (no handoff) during native first-run onboarding', () => {
    mockEntry = 'onboarding';

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    expect(mockRequestOpenConnectSync).not.toHaveBeenCalled();
    expect(json).toContain('Bring every conversation into');
    expect(json).toContain('Desktop Import');
  });

  it('should still render the full hub (no handoff) when opened from Settings on desktop', () => {
    setPlatform('web');
    mockEntry = 'settings';

    const tree = render(<ConnectSources />);
    const json = JSON.stringify(tree.toJSON());

    expect(mockRequestOpenConnectSync).not.toHaveBeenCalled();
    expect(json).toContain('Every connection in');
    expect(json).toContain('Desktop Import');
  });

  it('should render the "Last sync details" panel with the newest-event date and totals when a Google account is connected and a diagnostic is stored', async () => {
    const tree = await renderWithDiag();
    expandCalendar(tree);
    expandSyncDetails(tree);

    const json = JSON.stringify(tree.toJSON());
    const expectedNewest = new Date(Date.parse(IMPORT_DIAG.calendars[0].lastStart)).toLocaleString();

    expect(json).toContain(expectedNewest);
    expect(json).toContain('Events fetched: 120');
    expect(json).toContain('Meetings created: 7');
    expect(json).toContain('(new 3)');
    expect(json).toContain('Skipped: noStart 2');
  });

  it('should NOT render the "Last sync details" panel when no diagnostic is stored', async () => {
    mockParseCalendarAccounts.mockReturnValue([{ email: 'me@example.com' }]);
    mockGetSetting.mockResolvedValue(undefined);
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <ConnectSources />
        </SafeAreaProvider>,
      );
    });
    expandCalendar(tree);

    const panelHeader = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Last sync details, expand',
    );

    expect(panelHeader).toHaveLength(0);
  });

  it('should copy the full pretty-printed diagnostic to the clipboard when "Copy details" is pressed', async () => {
    const tree = await renderWithDiag();
    expandCalendar(tree);
    expandSyncDetails(tree);

    await act(async () => {
      button(tree, 'Copy last sync details').props.onPress();
    });

    expect(mockSetStringAsync).toHaveBeenCalledWith(JSON.stringify(IMPORT_DIAG, null, 2));
  });

  // --- Activation-funnel analytics ------------------------------------------------------------------
  it('should fire source_connect_started for contacts when the Contacts row is synced', async () => {
    const tree = render(<ConnectSources />);

    await act(async () => {
      button(tree, 'Sync your contacts').props.onPress();
    });

    expect(mockedCaptureEvent).toHaveBeenCalledWith('source_connect_started', { source: 'contacts' });
  });

  it('should show the Contacts soft-ask before importing when permission is undetermined, and import only after Allow', async () => {
    // Undetermined permission (not granted, not permanently denied) → the OS prompt is about to
    // appear, so the pre-permission soft-ask must gate it.
    mockGetContactsAccess.mockResolvedValue({ granted: false });
    const tree = render(<ConnectSources />);

    await act(async () => {
      button(tree, 'Sync your contacts').props.onPress();
    });

    // Intent is still recorded, but the importer has NOT run — the soft-ask is up first.
    expect(mockedCaptureEvent).toHaveBeenCalledWith('source_connect_started', { source: 'contacts' });
    expect(mockStartContactsImport).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain('Find your people from Contacts');

    // Accepting the soft-ask runs the importer (which spends the real OS prompt).
    await act(async () => {
      buttonByText(tree, 'Allow contacts').props.onPress();
    });
    expect(mockStartContactsImport).toHaveBeenCalledTimes(1);
  });

  it('should NOT import when the Contacts soft-ask is dismissed with "Not now"', async () => {
    mockGetContactsAccess.mockResolvedValue({ granted: false });
    const tree = render(<ConnectSources />);

    await act(async () => {
      button(tree, 'Sync your contacts').props.onPress();
    });
    await act(async () => {
      buttonByText(tree, 'Not now').props.onPress();
    });

    // "Not now" leaves the OS prompt unspent — the importer never runs.
    expect(mockStartContactsImport).not.toHaveBeenCalled();
  });

  it('should mark the connect step reached during first-run onboarding', () => {
    mockEntry = 'onboarding';

    render(<ConnectSources />);
    const events = mockedCaptureEvent.mock.calls.map((call) => call[0]);

    expect(events).toContain('onboarding_connect_reached');
    expect(mockedCaptureEvent).toHaveBeenCalledWith('onboarding_step_viewed', { step: 'connect' });
  });

  it('should NOT mark the connect step reached when opened from Settings', () => {
    mockEntry = 'settings';

    render(<ConnectSources />);
    const events = mockedCaptureEvent.mock.calls.map((call) => call[0]);

    expect(events).not.toContain('onboarding_connect_reached');
  });
});
