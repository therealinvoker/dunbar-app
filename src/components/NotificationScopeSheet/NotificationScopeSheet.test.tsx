/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { NotificationScopeSheet } from './NotificationScopeSheet';

// Theme + circle hooks reach through the repository to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path (built-in
// circles, no stored settings).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

const mockRequestPermission = jest.fn(() => Promise.resolve(true));
jest.mock('@/lib/notifications', () => ({
  requestNotificationPermission: () => mockRequestPermission(),
}));

const mockSetSetting = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

const mockSettingsMap: Record<string, string | undefined> = {
  test_enabled: undefined,
  test_hour: '18',
  test_scope: '{}',
};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const onChange = jest.fn();

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <NotificationScopeSheet
          eyebrow="Birthdays"
          headline="Birthday reminders"
          subhead="A morning nudge on a friend's birthday — which circles, and when."
          enabledSetting="test_enabled"
          enabledDefault={false}
          enableTitle="Birthday reminders"
          enableSub="A morning nudge on a friend's birthday"
          permissionLabel="birthday reminders"
          hourSetting="test_hour"
          scopeSetting="test_scope"
          defaultHour={18}
          scopeLabelPrefix="Birthday reminders"
          onChange={onChange}
        />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

describe('NotificationScopeSheet', () => {
  beforeEach(() => {
    onChange.mockClear();
    mockRequestPermission.mockClear();
    mockRequestPermission.mockResolvedValue(true);
    mockSetSetting.mockClear();
    mockSettingsMap.test_enabled = undefined;
    mockSettingsMap.test_hour = '18';
    mockSettingsMap.test_scope = '{}';
  });

  it('should reflect the master enable state from its setting default', () => {
    const tree = render();

    const master = switchByLabel(tree, 'Birthday reminders');

    expect(master.props.accessibilityState.checked).toBe(false);
  });

  it('should request permission and persist the flag when the master is enabled', async () => {
    const tree = render();

    await act(async () => {
      switchByLabel(tree, 'Birthday reminders').props.onPress();
    });

    expect(mockRequestPermission).toHaveBeenCalled();
    expect(mockSetSetting).toHaveBeenCalledWith('test_enabled', '1');
    expect(onChange).toHaveBeenCalled();
  });

  it('should not persist the flag when permission is denied on enable', async () => {
    mockRequestPermission.mockResolvedValue(false);
    const tree = render();

    await act(async () => {
      switchByLabel(tree, 'Birthday reminders').props.onPress();
    });

    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('should default every ring on and Network off in the scope toggles', () => {
    const tree = render();

    const inner = switchByLabel(tree, 'Birthday reminders for Inner');
    const network = switchByLabel(tree, 'Birthday reminders for Network');

    expect(inner.props.accessibilityState.checked).toBe(true);
    expect(network.props.accessibilityState.checked).toBe(false);
  });

  it('should expose the selected reminder time as an accessible button', () => {
    const tree = render();

    const sixPm = tree.root.find(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Remind at 6pm',
    );

    expect(sixPm.props.accessibilityState).toEqual({ selected: true });
  });

  it('should notify the caller to reschedule when a circle scope is toggled', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Birthday reminders for Network').props.onPress();
    });

    expect(onChange).toHaveBeenCalled();
  });

  it('should notify the caller to reschedule when the reminder time changes', () => {
    const tree = render();

    act(() => {
      tree.root
        .find(
          (n) =>
            n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Remind at 8am',
        )
        .props.onPress();
    });

    expect(onChange).toHaveBeenCalled();
  });

  it('should expose an accessible Close control', () => {
    const tree = render();

    const close = tree.root.find(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Close',
    );

    expect(close.props.accessibilityRole).toBe('button');
    expect(close.props.accessibilityLabel).toBe('Close');
  });
});
