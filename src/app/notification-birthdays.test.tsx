/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { syncBirthdayNotifications } from '@/lib/birthday-notifications';

import NotificationBirthdays from './notification-birthdays';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

jest.mock('@/lib/birthday-notifications', () => ({
  BIRTHDAY_ENABLED_SETTING: 'birthday_reminders_enabled',
  BIRTHDAY_HOUR_SETTING: 'birthday_reminder_hour',
  BIRTHDAY_SCOPE_SETTING: 'birthday_scope',
  syncBirthdayNotifications: jest.fn(() => Promise.resolve(true)),
}));

const settingsMap: Record<string, string | undefined> = {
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
        <NotificationBirthdays />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

describe('Birthday circles sub-screen', () => {
  beforeEach(() => {
    (syncBirthdayNotifications as jest.Mock).mockClear();
    settingsMap.birthday_reminder_hour = '9';
    settingsMap.birthday_scope = '{}';
  });

  it('should default every ring on and Network off with birthday-labelled toggles', () => {
    const tree = render();

    const inner = switchByLabel(tree, 'Birthday reminders for Inner');
    const network = switchByLabel(tree, 'Birthday reminders for Network');

    expect(inner.props.accessibilityState.checked).toBe(true);
    expect(network.props.accessibilityState.checked).toBe(false);
  });

  it('should reschedule birthday reminders when a circle scope is toggled', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Birthday reminders for Network').props.onPress();
    });

    expect(syncBirthdayNotifications).toHaveBeenCalled();
  });

  it('should surface the stored reminder time as the selected button', () => {
    const tree = render();

    const nineAm = tree.root.find(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Remind at 9am',
    );

    expect(nineAm.props.accessibilityState).toEqual({ selected: true });
  });
});
