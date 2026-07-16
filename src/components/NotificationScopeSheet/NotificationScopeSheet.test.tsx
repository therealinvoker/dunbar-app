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

const settingsMap: Record<string, string | undefined> = {
  test_hour: '18',
  test_scope: '{}',
};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => settingsMap[key],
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
          eyebrow="Rhythm"
          headline="Rhythm reminders"
          subhead="Which circles count toward your daily catch-up nudge, and when."
          hourSetting="test_hour"
          scopeSetting="test_scope"
          defaultHour={18}
          scopeLabelPrefix="Rhythm reminders"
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
    settingsMap.test_hour = '18';
    settingsMap.test_scope = '{}';
  });

  it('should default every ring on and Network off in the scope toggles', () => {
    const tree = render();

    const inner = switchByLabel(tree, 'Rhythm reminders for Inner');
    const network = switchByLabel(tree, 'Rhythm reminders for Network');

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
      switchByLabel(tree, 'Rhythm reminders for Network').props.onPress();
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
