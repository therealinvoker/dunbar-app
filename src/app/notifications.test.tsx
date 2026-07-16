/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { syncBirthdayNotifications } from '@/lib/birthday-notifications';

import Notifications from './notifications';

// Theme + circle hooks reach through the repository to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path (built-in
// circles, no stored settings). `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// The scheduler pulls in expo-notifications / background-task at load; mock it to
// plain constants + a spy so the screen renders and we can assert it reschedules.
jest.mock('@/lib/birthday-notifications', () => ({
  BIRTHDAY_ENABLED_SETTING: 'birthday_reminders_enabled',
  BIRTHDAY_HOUR_SETTING: 'birthday_reminder_hour',
  BIRTHDAY_SCOPE_SETTING: 'birthday_scope',
  syncBirthdayNotifications: jest.fn(() => Promise.resolve(true)),
}));

jest.mock('@/lib/notifications', () => ({
  requestNotificationPermission: jest.fn(() => Promise.resolve(true)),
}));

// Drive the reactive settings reads directly so we can render the enabled state.
const settingsMap: Record<string, string | undefined> = {
  birthday_reminders_enabled: '1',
  birthday_reminder_hour: '9',
  birthday_scope: '{}',
};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => settingsMap[key],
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
        <Notifications />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const switchByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

describe('Notifications screen', () => {
  beforeEach(() => {
    (syncBirthdayNotifications as jest.Mock).mockClear();
    settingsMap.birthday_reminders_enabled = '1';
    settingsMap.birthday_reminder_hour = '9';
    settingsMap.birthday_scope = '{}';
  });

  it('should render the master Birthday reminders switch reflecting the enabled state', () => {
    const tree = render();

    const master = switchByLabel(tree, 'Birthday reminders');

    expect(master.props.accessibilityState).toEqual({ checked: true, disabled: false });
  });

  it('should default every ring on and Network off in the scope toggles', () => {
    const tree = render();

    const inner = switchByLabel(tree, 'Birthday reminders for Inner');
    const network = switchByLabel(tree, 'Birthday reminders for Network');

    expect(inner.props.accessibilityState.checked).toBe(true);
    expect(network.props.accessibilityState.checked).toBe(false);
  });

  it('should reschedule reminders when a circle scope is toggled', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Birthday reminders for Network').props.onPress();
    });

    expect(syncBirthdayNotifications).toHaveBeenCalled();
  });

  it('should expose the selected reminder time as an accessible button', () => {
    const tree = render();

    const nineAm = tree.root.find(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Remind at 9am',
    );

    expect(nineAm.props.accessibilityState).toEqual({ selected: true });
  });

  it('should hide the scope + time sections when reminders are disabled', () => {
    settingsMap.birthday_reminders_enabled = '0';

    const tree = render();

    const scopeToggles = tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'switch' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Birthday reminders for'),
    );

    expect(scopeToggles).toHaveLength(0);
  });
});
