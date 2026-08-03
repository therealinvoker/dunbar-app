/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { CAL_CONNECTED_SETTING_KEY } from '@/data/repository';

import { CalendarReauthBanner } from './CalendarReauthBanner';

// The theme hook reaches the SQLite-backed db at load time; stub it to the no-db
// path so the banner renders in isolation (mirrors connect-sources.test.tsx).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

// Reactive settings are read via `useSetting`; drive them from a per-test map so
// the banner sees whatever reauth / connected-account state each case sets up.
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettings[key],
}));

// Keep the real setting-key constant + parser semantics, but avoid loading the
// sync module's native deps (expo-auth-session) into the test.
const REAUTH_KEY = 'cal_google_reauth_needed';
jest.mock('@/lib/calendar-google-sync', () => ({
  CAL_GOOGLE_REAUTH_SETTING_KEY: 'cal_google_reauth_needed',
  parseCalendarReauthEmails: (raw?: string | null): string[] => {
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string') : [];
    } catch {
      return [];
    }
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
        <CalendarReauthBanner />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** The Reconnect button by its exact accessibilityLabel, or undefined when absent. */
function reconnectButton(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === 'Reconnect Google Calendar',
  )[0];
}

/** Connected-accounts marker (JSON list of `{ email }`) for the given emails. */
function connectedAccounts(...emails: string[]): string {
  return JSON.stringify(emails.map((email) => ({ email, message: '' })));
}

describe('CalendarReauthBanner', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSettings = {};
  });

  it('should render nothing when no account is flagged for re-auth', () => {
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('a@example.com');

    const tree = render();
    const button = reconnectButton(tree);

    expect(button).toBeUndefined();
  });

  it('should render nothing when a flagged account is no longer connected (stale flag)', () => {
    mockSettings[REAUTH_KEY] = JSON.stringify(['gone@example.com']);
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('present@example.com');

    const tree = render();
    const button = reconnectButton(tree);
    const json = JSON.stringify(tree.toJSON());

    expect(button).toBeUndefined();
    expect(json).not.toContain('keep your calendar up to date');
  });

  it('should prompt to reconnect a connected account whose token was rejected', () => {
    mockSettings[REAUTH_KEY] = JSON.stringify(['a@example.com']);
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('a@example.com', 'b@example.com');

    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Reconnect a@example.com to keep your calendar up to date.');
    expect(reconnectButton(tree)).toBeTruthy();
  });

  it('should summarize the count when several connected accounts need re-auth', () => {
    mockSettings[REAUTH_KEY] = JSON.stringify(['a@example.com', 'b@example.com']);
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('a@example.com', 'b@example.com');

    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Reconnect 2 calendar accounts to keep your calendar up to date.');
  });

  it('should route to the Connections hub when Reconnect is pressed', () => {
    mockSettings[REAUTH_KEY] = JSON.stringify(['a@example.com']);
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('a@example.com');

    const tree = render();
    act(() => {
      reconnectButton(tree).props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/onboarding/connect-sources',
      params: { entry: 'settings' },
    });
  });

  it('should expose the banner as an alert with an accessible Reconnect button (a11y)', () => {
    mockSettings[REAUTH_KEY] = JSON.stringify(['a@example.com']);
    mockSettings[CAL_CONNECTED_SETTING_KEY] = connectedAccounts('a@example.com');

    const tree = render();
    const alert = tree.root.findAll((node) => node.props.accessibilityRole === 'alert')[0];
    const button = reconnectButton(tree);

    expect(alert).toBeTruthy();
    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe('Reconnect Google Calendar');
  });
});
