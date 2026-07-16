/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { syncBirthdayNotifications } from '@/lib/birthday-notifications';

import Notifications from './notifications';

// Theme + circle hooks reach through the repository to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: mockPush }),
}));

jest.mock('@/lib/birthday-notifications', () => ({
  BIRTHDAY_ENABLED_SETTING: 'birthday_reminders_enabled',
  syncBirthdayNotifications: jest.fn(() => Promise.resolve(true)),
}));

jest.mock('@/lib/notifications', () => ({
  requestNotificationPermission: jest.fn(() => Promise.resolve(true)),
}));

const settingsMap: Record<string, string | undefined> = {
  birthday_reminders_enabled: '1',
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

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

describe('Notifications hub screen', () => {
  beforeEach(() => {
    (syncBirthdayNotifications as jest.Mock).mockClear();
    mockPush.mockClear();
    settingsMap.birthday_reminders_enabled = '1';
  });

  it('should render the birthday category master switch reflecting its enabled state', () => {
    const tree = render();

    const birthday = switchByLabel(tree, 'Birthday reminders');

    expect(birthday.props.accessibilityState).toEqual({ checked: true, disabled: false });
  });

  it('should show the birthday disclosure button only while birthdays are enabled', () => {
    const tree = render();

    const disclosure = buttonByLabel(tree, 'Choose birthday circles and time');

    expect(disclosure.length).toBeGreaterThan(0);
  });

  it('should open the birthday sub-screen when its disclosure is tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose birthday circles and time')[0]!.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-birthdays');
  });

  it('should reschedule birthday reminders when the birthday master is toggled', async () => {
    settingsMap.birthday_reminders_enabled = '0';

    const tree = render();

    await act(async () => {
      switchByLabel(tree, 'Birthday reminders').props.onPress();
    });

    expect(syncBirthdayNotifications).toHaveBeenCalled();
  });
});
