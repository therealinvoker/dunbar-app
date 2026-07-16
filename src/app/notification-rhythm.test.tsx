/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { syncRhythmNotifications } from '@/lib/rhythm-notifications';

import NotificationRhythm from './notification-rhythm';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

jest.mock('@/lib/rhythm-notifications', () => ({
  RHYTHM_ENABLED_SETTING: 'rhythm_reminders_enabled',
  RHYTHM_HOUR_SETTING: 'rhythm_reminder_hour',
  RHYTHM_SCOPE_SETTING: 'rhythm_scope',
  syncRhythmNotifications: jest.fn(() => Promise.resolve(true)),
}));

const settingsMap: Record<string, string | undefined> = {
  rhythm_reminder_hour: '18',
  rhythm_scope: '{}',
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
        <NotificationRhythm />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

describe('Rhythm circles sub-screen', () => {
  beforeEach(() => {
    (syncRhythmNotifications as jest.Mock).mockClear();
    settingsMap.rhythm_reminder_hour = '18';
    settingsMap.rhythm_scope = '{}';
  });

  it('should default every ring on and Network off with rhythm-labelled toggles', () => {
    const tree = render();

    const inner = switchByLabel(tree, 'Rhythm reminders for Inner');
    const network = switchByLabel(tree, 'Rhythm reminders for Network');

    expect(inner.props.accessibilityState.checked).toBe(true);
    expect(network.props.accessibilityState.checked).toBe(false);
  });

  it('should reschedule rhythm reminders when a circle scope is toggled', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Rhythm reminders for Inner').props.onPress();
    });

    expect(syncRhythmNotifications).toHaveBeenCalled();
  });

  it('should surface the stored reminder time as the selected button', () => {
    const tree = render();

    const sixPm = tree.root.find(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Remind at 6pm',
    );

    expect(sixPm.props.accessibilityState).toEqual({ selected: true });
  });
});
