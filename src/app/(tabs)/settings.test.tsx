/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Settings from './settings';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in circles/theme, no
// stored settings ⇒ birthday reminders resolve to their default-on state).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

const mockSettingsMap: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
  useCadenceDays: () => ({}),
  useDuplicateCandidates: () => ({ clusters: [], loading: false }),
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

describe('Settings ▸ Notifications section', () => {
  beforeEach(() => {
    mockPush.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface Birthdays and Rhythm as distinct accessible rows', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');
    const rhythm = buttonByLabel(tree, 'Rhythm');

    expect(birthdays.props.accessibilityRole).toBe('button');
    expect(rhythm.props.accessibilityRole).toBe('button');
  });

  it('should deep-link the Birthdays row straight into the birthday sub-screen', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Birthdays').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-birthdays');
  });

  it('should deep-link the Rhythm row straight into the rhythm sub-screen', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Rhythm').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-rhythm');
  });

  it('should default the Birthdays row to On for a fresh install (no stored value)', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');
    const onLabel = birthdays.findAll((n) => n.props.children === 'On');

    expect(onLabel.length).toBeGreaterThan(0);
  });
});
