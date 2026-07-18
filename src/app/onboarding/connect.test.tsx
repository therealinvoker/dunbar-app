/// <reference types="jest" />
import { Linking } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Connect from './connect';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockPush = jest.fn();
let mockParams: { entry?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack, push: mockPush }),
  useLocalSearchParams: () => mockParams,
}));

// OAuth plumbing: keep the redirect helper + auth-request hook inert so the
// screen mounts without touching the network or native browser.
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('expo-auth-session', () => ({
  makeRedirectUri: () => 'dunbar://redirect',
  useAuthRequest: () => [null, null, jest.fn()],
  exchangeCodeAsync: jest.fn(),
}));

// Persisting settings is I/O; capture the writes so the finish path can be
// asserted. Keep the rest of the repository real (no-db path).
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  getSetting: jest.fn().mockResolvedValue(undefined),
  disconnectCalendar: jest.fn(),
}));

jest.mock('@/hooks/use-dunbar-data', () => ({ useSetting: () => undefined }));
jest.mock('@/hooks/use-success-toast', () => ({ showSuccessToast: jest.fn() }));

// Connector stores + side-effecting helpers: report idle state and no-op the
// import/scoring actions so the screen renders its connectable rows cleanly.
jest.mock('@/lib/calendar-sync', () => ({
  useCalendarSync: () => ({ status: 'idle', fraction: 0, imported: 0, unavailable: false }),
  startCalendarImport: jest.fn(),
}));
jest.mock('@/lib/scoring', () => ({
  CONTACTS_IMPORTED_KEY: 'contacts_imported',
  useContactsImport: () => ({
    status: 'idle',
    fraction: 0,
    imported: 0,
    unavailable: false,
    needsSettings: false,
    needsPermission: false,
  }),
  startContactsImport: jest.fn(),
  rescoreInBackground: jest.fn(),
  contactsSettingsOpened: jest.fn(),
}));
jest.mock('@/lib/meta-import', () => ({
  useMetaImport: () => ({
    status: 'idle',
    target: null,
    imported: 0,
    updated: 0,
    fraction: 0,
    error: undefined,
  }),
}));
jest.mock('@/lib/google-calendar', () => ({ importGoogleCalendar: jest.fn() }));
jest.mock('@/lib/import-file', () => ({ importFromFile: jest.fn() }));
jest.mock('@/lib/interest', () => ({ recordInterest: jest.fn() }));
jest.mock('@/lib/notifications', () => ({ syncDailyNudgeFromSettings: jest.fn() }));

// Overlay menus are irrelevant to these assertions; render nothing.
jest.mock('@/components/CalendarConnectedMenu', () => ({ CalendarConnectedMenu: () => null }));
jest.mock('@/components/DisconnectCalendarDialog', () => ({ DisconnectCalendarDialog: () => null }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Connect />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const primaryButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((node) => node.props.accessibilityRole === 'button');

describe('Connect (first run)', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockPush.mockClear();
    mockSetSetting.mockClear();
    mockParams = {};
  });

  it('should label the step "Add Connections"', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Add Connections');
  });

  it('should render the friendships-by-strength headline', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('group your friendships by');
    expect(json).toContain('strength.');
  });

  it('should reassure that data is stored locally and connections can be added later', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('stays on your device');
    expect(json).toContain('Add more connections anytime in Settings');
    expect(json).not.toContain('🔒');
  });

  it('should offer an inline "template" link after the fields list', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    const link = tree.root.find((node) => node.props.accessibilityRole === 'link');

    expect(json).toContain('birthday, address, notes');
    expect(link.props.children).toBe('template');
  });

  it('should open the hosted template URL when the inline template link is tapped', () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const tree = render();

    const link = tree.root.find((node) => node.props.accessibilityRole === 'link');
    act(() => {
      link.props.onPress();
    });

    expect(openURL).toHaveBeenCalledWith('https://thedunbar.app/spreadsheet-template.csv');
    openURL.mockRestore();
  });

  it('should complete onboarding and land in Circles when finished', async () => {
    const tree = render();

    const button = primaryButton(tree);
    await act(async () => {
      button.props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '1');
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/circles');
  });
});

describe('Connect (opened from Settings)', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockSetSetting.mockClear();
    mockParams = { entry: 'settings' };
  });

  it('should keep the Settings entry eyebrow', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Mail and Calendar');
  });

  it('should dismiss back to Settings without completing onboarding', async () => {
    const tree = render();

    const button = primaryButton(tree);
    await act(async () => {
      button.props.onPress();
    });

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockSetSetting).not.toHaveBeenCalledWith('onboarding_complete', '1');
  });
});
