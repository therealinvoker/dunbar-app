/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { syncBirthdayNotifications } from '@/lib/birthday-notifications';
import { syncRhythmNotifications } from '@/lib/rhythm-notifications';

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

jest.mock('@/lib/rhythm-notifications', () => ({
  RHYTHM_ENABLED_SETTING: 'rhythm_reminders_enabled',
  syncRhythmNotifications: jest.fn(() => Promise.resolve(true)),
}));

jest.mock('@/lib/notifications', () => ({
  requestNotificationPermission: jest.fn(() => Promise.resolve(true)),
}));

const settingsMap: Record<string, string | undefined> = {
  birthday_reminders_enabled: '1',
  rhythm_reminders_enabled: '0',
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
    (syncRhythmNotifications as jest.Mock).mockClear();
    mockPush.mockClear();
    settingsMap.birthday_reminders_enabled = '1';
    settingsMap.rhythm_reminders_enabled = '0';
  });

  it('should render both category master switches reflecting their enabled state', () => {
    const tree = render();

    const birthday = switchByLabel(tree, 'Birthday reminders');
    const rhythm = switchByLabel(tree, 'Rhythm reminders');

    expect(birthday.props.accessibilityState).toEqual({ checked: true, disabled: false });
    expect(rhythm.props.accessibilityState).toEqual({ checked: false, disabled: false });
  });

  it('should show the birthday disclosure button only while birthdays are enabled', () => {
    const tree = render();

    const disclosure = buttonByLabel(tree, 'Choose birthday circles and time');

    expect(disclosure.length).toBeGreaterThan(0);
  });

  it('should hide the rhythm disclosure button while rhythm reminders are off', () => {
    const tree = render();

    const disclosure = buttonByLabel(tree, 'Choose rhythm circles and time');

    expect(disclosure).toHaveLength(0);
  });

  it('should open the birthday sub-screen when its disclosure is tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose birthday circles and time')[0]!.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-birthdays');
  });

  it('should open the rhythm sub-screen when its disclosure is tapped', () => {
    settingsMap.rhythm_reminders_enabled = '1';

    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose rhythm circles and time')[0]!.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-rhythm');
  });

  it('should reschedule rhythm reminders when the rhythm master is enabled', async () => {
    settingsMap.rhythm_reminders_enabled = '0';

    const tree = render();

    await act(async () => {
      switchByLabel(tree, 'Rhythm reminders').props.onPress();
    });

    expect(syncRhythmNotifications).toHaveBeenCalled();
  });
});
