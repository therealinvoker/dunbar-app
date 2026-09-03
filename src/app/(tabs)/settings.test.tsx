/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { EMAIL_CLIENT_SETTING_KEY } from '@/lib/email-client';
import { DEFAULT_TEXT_CHANNEL_SETTING_KEY } from '@/lib/text-client';
import { DEVICE_SYNC_SOURCE } from '@/lib/import-history';
import { setThemePref } from '@/hooks/use-theme';

import Settings from './settings';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in circles/theme, no
// stored settings ⇒ birthday reminders resolve to their default-on state).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: mockReplace, back: jest.fn() }),
  useFocusEffect: () => {},
}));

const mockSettingsMap: Record<string, string | undefined> = {};
let mockImportEvents: {
  id: string;
  source: string;
  createdAt: number;
  addedCount: number | null;
  updatedCount: number | null;
  touchpointsAdded?: number | null;
  circlesAdded?: number | null;
  peerLabel?: string | null;
}[] = [];
// Reversible actions (merge/delete/move) for the Settings ▸ History "recent actions" list.
let mockRecentActions: {
  id: string;
  kind: 'merge' | 'delete' | 'move';
  createdAt: number;
  summary: string;
  payload: string;
  undoneAt: number | null;
}[] = [];
// The paired-desktop record drives the "Paired devices" status/Unpair row (§5). Null = unpaired
// (the row is hidden); set it per-test to exercise the paired path.
let mockPairedDesktop: {
  id: string;
  lastKnownHost: string | null;
  lastKnownPort: number | null;
  token: string;
  peerLabel: string;
  pairedAt: number;
  lastSyncedAt: number | null;
} | null = null;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
  useCadenceDays: () => ({}),
  useDuplicateCandidates: () => ({ clusters: [], loading: false }),
  useImportEvents: () => mockImportEvents,
  useRecentActions: () => mockRecentActions,
  usePeople: () => [],
  useRemovedPeopleCount: () => 0,
  usePairedDesktop: () => mockPairedDesktop,
}));

// Unpairing forgets the record; capture the call so the Unpair-confirm test can assert it fires
// without touching the DB.
const mockClearPairedDesktop = jest.fn();
jest.mock('@/lib/paired-desktop', () => ({
  clearPairedDesktop: (...args: unknown[]) => mockClearPairedDesktop(...args),
}));

// Persisting settings is I/O; capture the writes so we can assert the Rhythm
// Nudge toggle maps ON/OFF back to the stored `paused` flag.
const mockSetSetting = jest.fn();
const mockResortCircles = jest.fn(() => Promise.resolve(0));
const mockUndoRecordedAction = jest.fn((..._args: unknown[]) => Promise.resolve(true));
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  resortCirclesByQuota: () => mockResortCircles(),
  undoRecordedAction: (...args: unknown[]) => mockUndoRecordedAction(...args),
}));

// Analytics capture is best-effort/network; mock it so the Privacy ▸ Analytics
// toggle test can assert the `settings_toggle_changed` event without a real POST.
jest.mock('@/lib/analytics', () => ({ captureEvent: jest.fn() }));
import { captureEvent } from '@/lib/analytics';
const mockedCaptureEvent = captureEvent as jest.MockedFunction<typeof captureEvent>;

// The analytics consent module reads/writes the synced settings row; mock it so
// the card reflects opt-out state via `isAnalyticsOn` and the write is a spy.
const mockSetAnalyticsConsent = jest.fn();
jest.mock('@/lib/analytics/consent', () => ({
  ANALYTICS_OPT_OUT_SETTING: 'analytics_opt_out',
  isAnalyticsOn: (raw?: string | null) => raw !== '1',
  setAnalyticsConsent: (...args: unknown[]) => mockSetAnalyticsConsent(...args),
}));

// The location row mirrors a live OS permission, so drive its three states directly
// rather than through expo-location. `null` is the real pre-read default and keeps the
// row hidden for every other test on this screen, exactly as it is before the first
// permission read lands.
const mockLocationActivate = jest.fn();
let mockLocationState: 'granted' | 'ask' | 'blocked' | null = null;
jest.mock('@/hooks/use-location-setting', () => ({
  LOCATION_ROW_SUPPORTED: true,
  useLocationSetting: () => ({ state: mockLocationState, activate: mockLocationActivate }),
}));

// The guided walkthrough is inert for these assertions (phase stays idle), so the
// tour overlay never mounts.
jest.mock('@/hooks/use-circles-tour-phase', () => ({
  useTourPhase: () => 'idle',
  advanceTourToClosing: jest.fn(),
  resetTourPhase: jest.fn(),
}));

// Scheduling I/O fires from a render effect; keep it a no-op so the screen mounts
// without touching expo-notifications.
jest.mock('@/lib/notifications', () => ({ syncDailyNudge: jest.fn() }));

// Heavy, unrelated children — render nothing so the test stays focused on the
// Notifications section rows.
jest.mock('@/components/SettingsTour', () => ({ SettingsTour: () => null }));
jest.mock('@/components/InvitePicker', () => ({ InvitePicker: () => null }));
jest.mock('@/components/InputDialog', () => ({ InputDialog: () => null }));

// Capture the email-app picker's props so the Connections ▸ Email tests can drive
// a selection without rendering the real, theme-backed sheet.
const mockEmailPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/EmailClientPicker', () => ({
  EmailClientPicker: (props: Record<string, any>) => {
    mockEmailPicker.props = props;
    return null;
  },
}));

// Same treatment for the messaging-app picker (extended with the "Ask me"
// option) so the Your data ▸ Messaging app tests can drive a selection without
// rendering the real sheet.
const mockTextPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/TextClientPicker', () => ({
  TextClientPicker: (props: Record<string, any>) => {
    mockTextPicker.props = props;
    return null;
  },
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Settings />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

// The Rhythm Nudge toggle now lives INSIDE the expanded Reach-out rhythm editor
// (not a standalone always-visible row), so tests that assert on the switch must
// open the section first by pressing the collapsed "Reach-out rhythm" row.
const expandRhythm = (tree: TestRenderer.ReactTestRenderer): void => {
  act(() => {
    buttonByLabel(tree, 'Reach-out rhythm').props.onPress();
  });
};

describe('Settings ▸ Notifications section', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetSetting.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Birthdays deep-link row as an accessible button', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');

    expect(birthdays.props.accessibilityRole).toBe('button');
  });

  it('should deep-link the Birthdays row straight into the birthday sub-screen', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Birthdays').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-birthdays');
  });

  it('should default the Birthdays row to On for a fresh install (no stored value)', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');
    const onLabel = birthdays.findAll((n) => n.props.children === 'On');

    expect(onLabel.length).toBeGreaterThan(0);
  });

  it('should no longer surface a standalone Rhythm notification row', () => {
    const tree = render();

    const rhythmRows = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Rhythm',
    );

    expect(rhythmRows).toHaveLength(0);
  });

  it('should relocate the Reach-out rhythm editor into the section', () => {
    const tree = render();

    const heading = tree.root.findAll((n) => n.props.children === 'Reach-out rhythm');

    expect(heading.length).toBeGreaterThan(0);
  });

  it('should not show a standalone Rhythm Nudge switch while the rhythm editor is collapsed', () => {
    const tree = render();

    const nudges = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === 'Rhythm Nudge',
    );

    expect(nudges).toHaveLength(0);
  });

  it('should fold the Rhythm Nudge toggle into the expanded rhythm control as an accessible switch', () => {
    const tree = render();
    expandRhythm(tree);

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityRole).toBe('switch');
  });

  it('should default Rhythm Nudge to On (checked) for a fresh install with no stored paused flag', () => {
    const tree = render();
    expandRhythm(tree);

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityState.checked).toBe(true);
  });

  it('should keep an existing paused user as Rhythm Nudge Off (unchecked)', () => {
    mockSettingsMap.paused = '1';
    const tree = render();
    expandRhythm(tree);

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityState.checked).toBe(false);
  });

  it('should summarize the Rhythm Nudge state as On in the collapsed rhythm row', () => {
    const tree = render();

    const rhythmRow = buttonByLabel(tree, 'Reach-out rhythm');
    const onLabel = rhythmRow.findAll((n) => n.props.children === 'On');

    expect(onLabel.length).toBeGreaterThan(0);
  });

  it('should turn the nudge off by writing the paused flag when toggled on', () => {
    const tree = render();
    expandRhythm(tree);

    act(() => {
      switchByLabel(tree, 'Rhythm Nudge').props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '1');
  });
});

describe('Settings ▸ Profile', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('should surface the Profile row as an accessible button', () => {
    const tree = render();

    const profile = buttonByLabel(tree, 'Edit your profile');

    expect(profile.props.accessibilityRole).toBe('button');
  });

  it('should open the Profile modal when the row is tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Edit your profile').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/profile');
  });

  it('should no longer surface the link/unlink actions on the Settings page', () => {
    const tree = render();

    const link = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Link my contact card',
    );

    expect(link).toHaveLength(0);
  });
});

describe('Settings ▸ Connections ▸ Email', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetSetting.mockClear();
    mockEmailPicker.props = null;
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Email row as an accessible button', () => {
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');

    expect(email.props.accessibilityRole).toBe('button');
  });

  it('should show Choose as the value when no email app has been picked yet', () => {
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');
    const chooseLabel = email.findAll((n) => n.props.children === 'Choose');

    expect(chooseLabel.length).toBeGreaterThan(0);
  });

  it('should show the stored client name as the value once one is chosen', () => {
    mockSettingsMap[EMAIL_CLIENT_SETTING_KEY] = 'gmail';
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');
    const nameLabel = email.findAll((n) => n.props.children === 'Gmail');

    expect(nameLabel.length).toBeGreaterThan(0);
  });

  it('should open the email-app picker when the row is tapped', () => {
    const tree = render();

    expect(mockEmailPicker.props?.visible).toBe(false);

    act(() => {
      buttonByLabel(tree, 'Choose your email app').props.onPress();
    });

    expect(mockEmailPicker.props?.visible).toBe(true);
  });

  it('should persist the chosen email app when a client is selected', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose your email app').props.onPress();
    });
    act(() => {
      mockEmailPicker.props?.onSelect('gmail');
    });

    expect(mockSetSetting).toHaveBeenCalledWith(EMAIL_CLIENT_SETTING_KEY, 'gmail');
    expect(mockEmailPicker.props?.visible).toBe(false);
  });
});

describe('Settings ▸ Your data ▸ Messaging app', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetSetting.mockClear();
    mockTextPicker.props = null;
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Messaging app row as an accessible button', () => {
    const tree = render();

    const messaging = buttonByLabel(tree, 'Choose your messaging app');

    expect(messaging.props.accessibilityRole).toBe('button');
  });

  it('should show "Ask me" as the value when no default has been picked yet', () => {
    const tree = render();

    const messaging = buttonByLabel(tree, 'Choose your messaging app');
    const askLabel = messaging.findAll((n) => n.props.children === 'Ask me');

    expect(askLabel.length).toBeGreaterThan(0);
  });

  it('should show the stored default (WhatsApp) as the value once chosen', () => {
    mockSettingsMap[DEFAULT_TEXT_CHANNEL_SETTING_KEY] = 'whatsapp';
    const tree = render();

    const messaging = buttonByLabel(tree, 'Choose your messaging app');
    const nameLabel = messaging.findAll((n) => n.props.children === 'WhatsApp');

    expect(nameLabel.length).toBeGreaterThan(0);
  });

  it('should show Messages as the value when the default is Messages', () => {
    mockSettingsMap[DEFAULT_TEXT_CHANNEL_SETTING_KEY] = 'messages';
    const tree = render();

    const messaging = buttonByLabel(tree, 'Choose your messaging app');
    const nameLabel = messaging.findAll((n) => n.props.children === 'Messages');

    expect(nameLabel.length).toBeGreaterThan(0);
  });

  it('should open the messaging-app picker (with the "Ask me" option) when the row is tapped', () => {
    const tree = render();

    expect(mockTextPicker.props?.visible).toBe(false);

    act(() => {
      buttonByLabel(tree, 'Choose your messaging app').props.onPress();
    });

    expect(mockTextPicker.props?.visible).toBe(true);
    expect(mockTextPicker.props?.includeAsk).toBe(true);
  });

  it('should preselect "Ask me" in the picker when no default is stored', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose your messaging app').props.onPress();
    });

    expect(mockTextPicker.props?.selectedId).toBe('ask');
  });

  it('should persist the chosen default (a synced setting) when a channel is selected', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose your messaging app').props.onPress();
    });
    act(() => {
      mockTextPicker.props?.onSelect('whatsapp');
    });

    expect(mockSetSetting).toHaveBeenCalledWith(DEFAULT_TEXT_CHANNEL_SETTING_KEY, 'whatsapp');
    expect(mockTextPicker.props?.visible).toBe(false);
  });
});

describe('Settings ▸ Your data ▸ Connect sources row (desktop consolidation)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    mockPush.mockClear();
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should keep the Connect sources row on web (desktop)', () => {
    (Platform as { OS: string }).OS = 'web';

    const tree = render();
    const connectSources = tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Connect sources',
    );

    expect(connectSources.length).toBeGreaterThan(0);
  });
});

// The same bundle runs on the phone and, as the Expo Web export, inside the Mac
// desktop shell — so a hardcoded device name in the privacy copy is wrong on one
// of the two surfaces.
describe('Settings ▸ Privacy ▸ On-device data', () => {
  const originalOS = Platform.OS;
  const shellWindow = window as unknown as { __DUNBAR_SQLJS_CLIENT__?: unknown };

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    delete shellWindow.__DUNBAR_SQLJS_CLIENT__;
  });

  const hasCopy = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
    tree.root.findAll((n) => n.props.children === text).length > 0;

  const IPHONE_COPY =
    'Your people, notes and history live on your iPhone. Pair a Mac and they sync directly between your two devices over your own network, with no server in between. Adding a contact by hand also notes where you are, to about a hundred metres — that reading never goes to a mapping service. Where searches and the venues on your calendar events do, so the map can place them.';
  const MAC_COPY =
    'Your people, notes and history live on your Mac. Pair your iPhone and they sync directly between your two devices over your own network, with no server in between. Where searches and the venues on your calendar events go to OpenStreetMap so the map can place them, and the map tiles come from CARTO.';

  it('should name the iPhone and disclose the add-contact location stamp on native', () => {
    (Platform as { OS: string }).OS = 'ios';

    const tree = render();

    expect(hasCopy(tree, IPHONE_COPY)).toBe(true);
  });

  // The stamp is iPhone-only (`useAddedLocation` returns early off native) and the
  // CARTO tiles are web-only, so the desktop shell must not inherit the phone's
  // disclosure — it is a different set of facts, not a different device name.
  it('should name the Mac and drop the phone-only location stamp in the desktop shell', () => {
    (Platform as { OS: string }).OS = 'web';
    shellWindow.__DUNBAR_SQLJS_CLIENT__ = {};

    const tree = render();

    expect(hasCopy(tree, MAC_COPY)).toBe(true);
    expect(hasCopy(tree, IPHONE_COPY)).toBe(false);
  });
});

// Deliberately a chevron row and not a switch, unlike the Diagnostics and Analytics
// cards beside it: this row reflects an OS permission Dunbar doesn't own, and in the
// one state that looks toggleable the user can refuse the system dialog and send a
// switch straight back to off on its own. These tests pin the divergence.
describe('Settings ▸ Privacy ▸ Location', () => {
  beforeEach(() => {
    mockLocationActivate.mockClear();
    mockLocationState = null;
  });

  afterEach(() => {
    mockLocationState = null;
  });

  // `deep: false` so a Pressable counts once, rather than once per nested instance
  // that inherits its accessibility props.
  const locationRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Location when adding people'),
      { deep: false },
    );

  const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
    tree.root.findAll((n) => n.props.children === text).length > 0;

  it('should render nothing until the first permission read lands', () => {
    const tree = render();

    // Anything else would flash a state the very next read might have to correct.
    expect(locationRows(tree)).toHaveLength(0);
    expect(hasText(tree, 'Location when adding people')).toBe(false);
  });

  it('should offer a chevron row rather than a switch in every state', () => {
    for (const state of ['granted', 'ask', 'blocked'] as const) {
      mockLocationState = state;

      const tree = render();

      expect(locationRows(tree)).toHaveLength(1);
      expect(
        tree.root.findAll(
          (n) =>
            n.props.accessibilityRole === 'switch' &&
            typeof n.props.accessibilityLabel === 'string' &&
            n.props.accessibilityLabel.startsWith('Location when adding people'),
        ),
      ).toHaveLength(0);
      // The same trailing chevron the neighbouring "Export my data" row uses.
      expect(locationRows(tree)[0].findAll((n) => n.props.children === '›').length).toBeGreaterThan(
        0,
      );
    }
  });

  it('should name iOS Settings and say the permission is on when granted', () => {
    mockLocationState = 'granted';

    const tree = render();

    expect(hasText(tree, 'On · iOS Settings')).toBe(true);
    expect(locationRows(tree)[0].props.accessibilityLabel).toBe(
      'Location when adding people, on. Opens iOS Settings.',
    );
  });

  it('should promise an ask, not a grant, while the system prompt is unspent', () => {
    mockLocationState = 'ask';

    const tree = render();

    // This is the one state that acts in place — so it must not read as a trip out
    // to iOS Settings, where an app that has never requested has no row at all.
    expect(hasText(tree, 'Ask iOS')).toBe(true);
    expect(hasText(tree, 'On · iOS Settings')).toBe(false);
    expect(hasText(tree, 'Off · iOS Settings')).toBe(false);
    expect(locationRows(tree)[0].props.accessibilityLabel).toBe(
      'Location when adding people, off. Asks iOS for permission.',
    );
  });

  it('should name iOS Settings and say the permission is off when blocked', () => {
    mockLocationState = 'blocked';

    const tree = render();

    expect(hasText(tree, 'Off · iOS Settings')).toBe(true);
    expect(locationRows(tree)[0].props.accessibilityLabel).toBe(
      'Location when adding people, off. Opens iOS Settings.',
    );
  });

  it('should hand a tap to the hook in every state, which owns the three-way branch', () => {
    for (const state of ['granted', 'ask', 'blocked'] as const) {
      mockLocationActivate.mockClear();
      mockLocationState = state;
      const tree = render();

      act(() => {
        locationRows(tree)[0].props.onPress();
      });

      expect(mockLocationActivate).toHaveBeenCalledTimes(1);
    }
  });
});

describe('Settings ▸ Privacy ▸ Analytics', () => {
  beforeEach(() => {
    mockSetAnalyticsConsent.mockClear();
    mockedCaptureEvent.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Analytics opt-out as an accessible switch', () => {
    const tree = render();

    const analytics = switchByLabel(tree, 'Analytics');

    expect(analytics.props.accessibilityRole).toBe('switch');
  });

  it('should default Analytics to On (checked) for a fresh install with no stored opt-out', () => {
    const tree = render();

    const analytics = switchByLabel(tree, 'Analytics');

    expect(analytics.props.accessibilityState.checked).toBe(true);
  });

  it('should reflect an opted-out user as Off (unchecked)', () => {
    mockSettingsMap.analytics_opt_out = '1';
    const tree = render();

    const analytics = switchByLabel(tree, 'Analytics');

    expect(analytics.props.accessibilityState.checked).toBe(false);
  });

  it('should persist the choice and record settings_toggle_changed when toggled off', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Analytics').props.onPress();
    });

    expect(mockSetAnalyticsConsent).toHaveBeenCalledWith(false);
    expect(mockedCaptureEvent).toHaveBeenCalledWith('settings_toggle_changed', {
      setting: 'analytics',
      enabled: false,
    });
  });
});

describe('Settings ▸ Your data ▸ Pair devices row', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    mockPush.mockClear();
    delete (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should surface the Pair devices row on web (desktop)', () => {
    (Platform as { OS: string }).OS = 'web';

    const tree = render();
    const pairDevices = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Pair devices',
    );

    expect(pairDevices.length).toBeGreaterThan(0);
  });

  it('should request the native Sync overlay (bump the host counter) on web, not navigate', () => {
    (Platform as { OS: string }).OS = 'web';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Pair devices').props.onPress();
    });

    const counter = (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;

    expect(counter).toBe(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should navigate to the /sync-devices route on native (never touches the host counter)', () => {
    (Platform as { OS: string }).OS = 'ios';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Pair devices').props.onPress();
    });

    const counter = (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;

    expect(mockPush).toHaveBeenCalledWith('/sync-devices');
    expect(counter).toBeUndefined();
  });
});

describe('Settings ▸ Replay tips', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockSetSetting.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Replay tips row as an accessible button', () => {
    const tree = render();

    const replay = buttonByLabel(tree, 'Replay tips');

    expect(replay.props.accessibilityRole).toBe('button');
  });

  it('should launch the full first-run flow (welcome in first-run mode) when tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    expect(mockReplace).toHaveBeenCalledWith('/onboarding/welcome');
  });

  it('should not use the return-to-Settings replay mode (no entry=settings param)', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    const settingsEntryNav = [...mockPush.mock.calls, ...mockReplace.mock.calls].filter(
      ([arg]) => typeof arg === 'object' && arg?.params?.entry === 'settings',
    );

    expect(settingsEntryNav).toHaveLength(0);
  });

  it('should reset onboarding_complete so the flow behaves like a fresh first run', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '0');
  });
});

/** Walk up from a node until an ancestor exposes an `onPress` handler. */
const pressableAncestor = (node: ReactTestInstance | null): ReactTestInstance | null => {
  let current = node;
  while (current && typeof current.props.onPress !== 'function') current = current.parent;
  return current;
};

describe('Settings ▸ Re-sort circles', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockResortCircles.mockClear();
  });

  it('should surface the Re-sort circles row as an accessible button', () => {
    const tree = render();

    const resort = buttonByLabel(tree, 'Re-sort circles');

    expect(resort.props.accessibilityRole).toBe('button');
  });

  it('should not re-sort until the confirm dialog is accepted', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Re-sort circles').props.onPress();
    });

    // Opening the confirm dialog alone must not run the sort.
    expect(mockResortCircles).not.toHaveBeenCalled();
  });

  it('should call the existing resortCirclesByQuota once the confirm is accepted', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Re-sort circles').props.onPress();
    });
    const confirmLabel = tree.root.find(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Re-sort',
    );
    const confirmBtn = pressableAncestor(confirmLabel);
    act(() => {
      confirmBtn?.props.onPress();
    });

    expect(mockResortCircles).toHaveBeenCalledTimes(1);
  });
});

/** Find text nodes whose (string) children contain `substr`. */
const textIncludes = (tree: TestRenderer.ReactTestRenderer, substr: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.props.children === 'string' && n.props.children.includes(substr));

describe('Settings ▸ History ▸ recent actions', () => {
  beforeEach(() => {
    mockRecentActions = [];
    mockUndoRecordedAction.mockClear();
  });

  afterEach(() => {
    mockRecentActions = [];
  });

  it('should list a reversible action with an Undo button', () => {
    mockRecentActions = [
      {
        id: 'ae_1',
        kind: 'merge',
        createdAt: Date.now(),
        summary: 'Merged Diana Bolo into Diana B',
        payload: '{}',
        undoneAt: null,
      },
    ];

    const tree = render();

    expect(textIncludes(tree, 'Merged Diana Bolo into Diana B').length).toBeGreaterThan(0);
    // The Undo affordance is present and reversible.
    expect(() => buttonByLabel(tree, 'Undo: Merged Diana Bolo into Diana B')).not.toThrow();
  });

  it('should dispatch the undo for the tapped action', () => {
    mockRecentActions = [
      {
        id: 'ae_42',
        kind: 'delete',
        createdAt: Date.now(),
        summary: 'Removed Sam',
        payload: '{}',
        undoneAt: null,
      },
    ];

    const tree = render();
    act(() => {
      buttonByLabel(tree, 'Undo: Removed Sam').props.onPress();
    });

    expect(mockUndoRecordedAction).toHaveBeenCalledWith('ae_42');
  });

  it('should show an already-undone action as Undone with no button', () => {
    mockRecentActions = [
      {
        id: 'ae_2',
        kind: 'move',
        createdAt: Date.now() - 1000,
        summary: 'Moved Alex to Friends',
        payload: '{}',
        undoneAt: Date.now(),
      },
    ];

    const tree = render();

    expect(textIncludes(tree, 'Undone').length).toBeGreaterThan(0);
    expect(() => buttonByLabel(tree, 'Undo: Moved Alex to Friends')).toThrow();
  });
});

describe('Settings ▸ Import history', () => {
  beforeEach(() => {
    mockImportEvents = [];
  });

  afterEach(() => {
    mockImportEvents = [];
  });

  it('should show the empty state when there are no past imports', () => {
    const tree = render();

    const empty = textIncludes(tree, 'No imports yet.');

    expect(empty.length).toBeGreaterThan(0);
  });

  it('should always show the re-import reassurance note', () => {
    const tree = render();

    const note = textIncludes(tree, 'Re-importing is safe');

    expect(note.length).toBeGreaterThan(0);
  });

  it('should list a past import with its friendly source label and count summary', () => {
    mockImportEvents = [
      { id: 'ie_1', source: 'meta', createdAt: Date.now(), addedCount: 42, updatedCount: 3 },
    ];

    const tree = render();

    const label = textIncludes(tree, 'Instagram & Facebook');
    const summary = textIncludes(tree, '42 added · 3 updated');

    expect(label.length).toBeGreaterThan(0);
    expect(summary.length).toBeGreaterThan(0);
  });

  it('should omit the count summary for an import with no known counts', () => {
    mockImportEvents = [
      { id: 'ie_2', source: 'whatsapp', createdAt: Date.now(), addedCount: null, updatedCount: null },
    ];

    const tree = render();

    const label = textIncludes(tree, 'WhatsApp');
    const addedText = textIncludes(tree, 'added');

    expect(label.length).toBeGreaterThan(0);
    expect(addedText).toHaveLength(0);
  });

  it('should not show the empty state once at least one import exists', () => {
    mockImportEvents = [
      { id: 'ie_3', source: 'spreadsheet', createdAt: Date.now(), addedCount: 5, updatedCount: 0 },
    ];

    const tree = render();

    const empty = textIncludes(tree, 'No imports yet.');

    expect(empty).toHaveLength(0);
  });
});

/** A completed device sync, as `import_events` stores it (people delta in `addedCount`). */
const syncEvent = (
  id: string,
  over: Partial<(typeof mockImportEvents)[number]> = {},
): (typeof mockImportEvents)[number] => ({
  id,
  source: DEVICE_SYNC_SOURCE,
  createdAt: Date.now(),
  addedCount: 0,
  updatedCount: null,
  touchpointsAdded: 0,
  circlesAdded: 0,
  peerLabel: 'your Mac',
  ...over,
});

/**
 * A content import row used to pad the list. `addedCount` doubles as a UNIQUE marker: source labels
 * like "Calendar" also appear in the Connections section, so presence/absence of a history row is
 * asserted on its "N added" summary instead.
 */
const contentEvent = (
  id: string,
  source: string,
  addedCount: number | null = null,
): (typeof mockImportEvents)[number] => ({
  id,
  source,
  createdAt: Date.now(),
  addedCount,
  updatedCount: null,
});

/** The expand/collapse control, found the way assistive tech would. */
const expanderByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityRole === 'button').find((n) => n.props.accessibilityLabel === label);

/** Any button whose accessibility label reads like the history expander. */
const anyExpander = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.accessibilityLabel === 'string' &&
      /^(Show \d+ more entr|Hide \d+ entr)/.test(n.props.accessibilityLabel),
  );

describe('Settings ▸ Import history ▸ device syncs', () => {
  beforeEach(() => {
    mockImportEvents = [];
  });

  afterEach(() => {
    mockImportEvents = [];
  });

  it('should render a completed sync naming the device and its deltas', () => {
    mockImportEvents = [
      syncEvent('ie_sync', { addedCount: 1, touchpointsAdded: 645, circlesAdded: 0 }),
    ];

    const tree = render();

    const title = textIncludes(tree, 'Synced with your Mac');
    const summary = textIncludes(tree, '1 person added · 645 new touchpoints');

    expect(title.length).toBeGreaterThan(0);
    expect(summary.length).toBeGreaterThan(0);
  });

  it('should render a sync that changed nothing as already up to date', () => {
    mockImportEvents = [syncEvent('ie_sync')];

    const tree = render();

    const summary = textIncludes(tree, 'Already up to date');

    expect(summary.length).toBeGreaterThan(0);
  });

  it('should show syncs alongside content imports in one list', () => {
    mockImportEvents = [
      syncEvent('ie_sync', { addedCount: 2, touchpointsAdded: 30 }),
      { id: 'ie_x', source: 'meta', createdAt: Date.now(), addedCount: 42, updatedCount: 3 },
    ];

    const tree = render();

    const sync = textIncludes(tree, 'Synced with your Mac');
    const meta = textIncludes(tree, 'Instagram & Facebook');

    expect(sync.length).toBeGreaterThan(0);
    expect(meta.length).toBeGreaterThan(0);
  });
});

describe('Settings ▸ Import history ▸ collapsing a long history', () => {
  beforeEach(() => {
    mockImportEvents = [];
  });

  afterEach(() => {
    mockImportEvents = [];
  });

  it('should show no expand control when the whole history fits the default view', () => {
    mockImportEvents = [syncEvent('s1'), syncEvent('s2'), contentEvent('i1', 'contacts')];

    const tree = render();

    const expanders = anyExpander(tree);

    expect(expanders).toHaveLength(0);
  });

  it('should show no expand control for exactly four entries with three syncs', () => {
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      contentEvent('i1', 'contacts', 901),
    ];

    const tree = render();

    const expanders = anyExpander(tree);
    const contacts = textIncludes(tree, '901 added');

    expect(expanders).toHaveLength(0);
    expect(contacts.length).toBeGreaterThan(0);
  });

  it('should collapse to four rows and say exactly how many entries are hidden', () => {
    // 3 syncs + 5 content imports = 8 entries. The default view keeps 3 syncs + the newest import.
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      contentEvent('i1', 'contacts', 901),
      contentEvent('i2', 'calendar', 902),
      contentEvent('i3', 'spreadsheet', 903),
      contentEvent('i4', 'whatsapp', 904),
      contentEvent('i5', 'imessage', 905),
    ];

    const tree = render();

    const expander = expanderByLabel(tree, 'Show 4 more entries');
    const visibleRow = textIncludes(tree, '901 added');
    const hiddenRow = textIncludes(tree, '902 added');

    expect(expander).toBeDefined();
    expect(visibleRow.length).toBeGreaterThan(0);
    expect(hiddenRow).toHaveLength(0);
  });

  it('should never let syncs fill the whole default view, keeping a real import visible', () => {
    // Five syncs are newer than the Contacts import, but the fourth slot is reserved for a
    // non-sync row — otherwise a burst of syncing would hide every genuine import.
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      syncEvent('s4'),
      syncEvent('s5'),
      contentEvent('i1', 'contacts', 901),
    ];

    const tree = render();

    const contacts = textIncludes(tree, '901 added');
    const expander = expanderByLabel(tree, 'Show 2 more entries');

    expect(contacts.length).toBeGreaterThan(0);
    expect(expander).toBeDefined();
  });

  it('should convey the collapsed state to assistive tech', () => {
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      contentEvent('i1', 'contacts', 901),
      contentEvent('i2', 'calendar', 902),
    ];

    const tree = render();

    const expander = expanderByLabel(tree, 'Show 1 more entry');

    expect(expander?.props.accessibilityState).toEqual({ expanded: false });
    expect(typeof expander?.props.accessibilityHint).toBe('string');
  });

  it('should reveal the hidden entries when expanded, and flip the control', () => {
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      contentEvent('i1', 'contacts', 901),
      contentEvent('i2', 'calendar', 902),
      contentEvent('i3', 'spreadsheet', 903),
    ];

    const tree = render();
    act(() => {
      expanderByLabel(tree, 'Show 2 more entries')?.props.onPress();
    });

    const calendar = textIncludes(tree, '902 added');
    const spreadsheet = textIncludes(tree, '903 added');
    const collapse = expanderByLabel(tree, 'Hide 2 entries');

    expect(calendar.length).toBeGreaterThan(0);
    expect(spreadsheet.length).toBeGreaterThan(0);
    expect(collapse?.props.accessibilityState).toEqual({ expanded: true });
  });

  it('should collapse again when the control is pressed a second time', () => {
    mockImportEvents = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      contentEvent('i1', 'contacts', 901),
      contentEvent('i2', 'calendar', 902),
    ];

    const tree = render();
    act(() => {
      expanderByLabel(tree, 'Show 1 more entry')?.props.onPress();
    });
    act(() => {
      expanderByLabel(tree, 'Hide 1 entry')?.props.onPress();
    });

    const calendar = textIncludes(tree, '902 added');
    const expander = expanderByLabel(tree, 'Show 1 more entry');

    expect(calendar).toHaveLength(0);
    expect(expander).toBeDefined();
  });
});

/** Find the most specific Pressable carrying `label` as a Text descendant (see import.test.tsx). */
function findPressableByText(
  tree: TestRenderer.ReactTestRenderer,
  label: RegExp,
): ReactTestInstance | undefined {
  const textsOf = (node: ReactTestInstance) =>
    node.findAll((child) => typeof child.type === 'string' && (child.type as string) === 'Text');
  const matches = tree.root
    .findAll((node) => typeof node.props?.onPress === 'function')
    .filter((node) =>
      textsOf(node).some((t) => {
        const kids = t.props.children;
        const text = Array.isArray(kids) ? kids.join('') : String(kids ?? '');
        return label.test(text);
      }),
    );
  return matches.sort((a, b) => textsOf(a).length - textsOf(b).length)[0];
}

describe('Settings ▸ Paired devices (§5)', () => {
  beforeEach(() => {
    mockPairedDesktop = null;
    mockClearPairedDesktop.mockClear();
  });

  it('should hide the Paired devices row while the phone is unpaired', () => {
    mockPairedDesktop = null;

    const tree = render();

    const row = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Paired devices — unpair',
    );

    expect(row).toHaveLength(0);
  });

  it('should surface a paired status row with the peer label once paired', () => {
    mockPairedDesktop = {
      id: 'paired',
      lastKnownHost: '10.0.0.2',
      lastKnownPort: 5555,
      token: 'tok',
      peerLabel: 'your Mac',
      pairedAt: 1_000,
      lastSyncedAt: null,
    };

    const tree = render();

    const status = textIncludes(tree, 'Paired with your Mac');

    expect(status.length).toBeGreaterThan(0);
  });

  it('should forget the pairing when the user confirms Unpair', () => {
    mockPairedDesktop = {
      id: 'paired',
      lastKnownHost: '10.0.0.2',
      lastKnownPort: 5555,
      token: 'tok',
      peerLabel: 'your Mac',
      pairedAt: 1_000,
      lastSyncedAt: 2_000,
    };

    const tree = render();
    act(() => {
      buttonByLabel(tree, 'Paired devices — unpair').props.onPress();
    });
    act(() => {
      findPressableByText(tree, /^Unpair$/i)?.props.onPress();
    });

    expect(mockClearPairedDesktop).toHaveBeenCalledTimes(1);
  });

  it('should NOT forget the pairing until the user confirms (opening the dialog is inert)', () => {
    mockPairedDesktop = {
      id: 'paired',
      lastKnownHost: '10.0.0.2',
      lastKnownPort: 5555,
      token: 'tok',
      peerLabel: 'your Mac',
      pairedAt: 1_000,
      lastSyncedAt: 2_000,
    };

    const tree = render();
    act(() => {
      buttonByLabel(tree, 'Paired devices — unpair').props.onPress();
    });

    expect(mockClearPairedDesktop).not.toHaveBeenCalled();
  });

  it('should expose the paired status row to assistive tech as a button', () => {
    mockPairedDesktop = {
      id: 'paired',
      lastKnownHost: '10.0.0.2',
      lastKnownPort: 5555,
      token: 'tok',
      peerLabel: 'your Mac',
      pairedAt: 1_000,
      lastSyncedAt: 2_000,
    };

    const tree = render();

    const row = buttonByLabel(tree, 'Paired devices — unpair');

    expect(row.props.accessibilityRole).toBe('button');
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` + `elevation: 4` uniquely
 * identify a lifted grouped setting section once the style array is flattened.
 */
function liftedSurfaceCount(tree: TestRenderer.ReactTestRenderer): number {
  return tree.root.findAll((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;
}

describe('Settings ▸ light-mode section contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift the grouped setting sections in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render();

    // Several grouped sections (Profile, Assistant, Your data, Notifications, …),
    // each a lifted card-like container on the Settings background.
    expect(liftedSurfaceCount(tree)).toBeGreaterThan(1);
  });

  it('should leave the grouped setting sections flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render();

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
