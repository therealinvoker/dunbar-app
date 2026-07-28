/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { EMAIL_CLIENT_SETTING_KEY } from '@/lib/email-client';
import { setThemePref } from '@/hooks/use-theme';

import Settings from './settings';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in circles/theme, no
// stored settings ⇒ birthday reminders resolve to their default-on state).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: mockReplace, back: jest.fn() }),
  useFocusEffect: () => {},
}));

const mockSettingsMap: Record<string, string | undefined> = {};
let mockImportEvents: {
  id: string;
  source: string;
  createdAt: number;
  addedCount: number | null;
  updatedCount: number | null;
}[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
  useCadenceDays: () => ({}),
  useDuplicateCandidates: () => ({ clusters: [], loading: false }),
  useImportEvents: () => mockImportEvents,
  usePeople: () => [],
  useRemovedPeopleCount: () => 0,
}));

// Persisting settings is I/O; capture the writes so we can assert the Rhythm
// Nudge toggle maps ON/OFF back to the stored `paused` flag.
const mockSetSetting = jest.fn();
const mockResortCircles = jest.fn(() => Promise.resolve(0));
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  resortCirclesByQuota: () => mockResortCircles(),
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

// Capture the email-app picker's props so the Connections ▸ Email tests can drive
// a selection without rendering the real, theme-backed sheet.
const mockEmailPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/EmailClientPicker', () => ({
  EmailClientPicker: (props: Record<string, any>) => {
    mockEmailPicker.props = props;
    return null;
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

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

describe('Settings ▸ Notifications section', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetSetting.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Birthdays deep-link row as an accessible button', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');

    expect(birthdays.props.accessibilityRole).toBe('button');
  });

  it('should deep-link the Birthdays row straight into the birthday sub-screen', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Birthdays').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/notification-birthdays');
  });

  it('should default the Birthdays row to On for a fresh install (no stored value)', () => {
    const tree = render();

    const birthdays = buttonByLabel(tree, 'Birthdays');
    const onLabel = birthdays.findAll((n) => n.props.children === 'On');

    expect(onLabel.length).toBeGreaterThan(0);
  });

  it('should no longer surface a standalone Rhythm notification row', () => {
    const tree = render();

    const rhythmRows = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Rhythm',
    );

    expect(rhythmRows).toHaveLength(0);
  });

  it('should relocate the Reach-out rhythm editor into the section', () => {
    const tree = render();

    const heading = tree.root.findAll((n) => n.props.children === 'Reach-out rhythm');

    expect(heading.length).toBeGreaterThan(0);
  });

  it('should fold the Rhythm Nudge toggle into the rhythm control as an accessible switch', () => {
    const tree = render();

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityRole).toBe('switch');
  });

  it('should default Rhythm Nudge to On (checked) for a fresh install with no stored paused flag', () => {
    const tree = render();

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityState.checked).toBe(true);
  });

  it('should keep an existing paused user as Rhythm Nudge Off (unchecked)', () => {
    mockSettingsMap.paused = '1';
    const tree = render();

    const nudge = switchByLabel(tree, 'Rhythm Nudge');

    expect(nudge.props.accessibilityState.checked).toBe(false);
  });

  it('should summarize the Rhythm Nudge state as On in the collapsed rhythm row', () => {
    const tree = render();

    const rhythmRow = buttonByLabel(tree, 'Reach-out rhythm');
    const onLabel = rhythmRow.findAll((n) => n.props.children === 'On');

    expect(onLabel.length).toBeGreaterThan(0);
  });

  it('should turn the nudge off by writing the paused flag when toggled on', () => {
    const tree = render();

    act(() => {
      switchByLabel(tree, 'Rhythm Nudge').props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '1');
  });
});

describe('Settings ▸ Profile', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('should surface the Profile row as an accessible button', () => {
    const tree = render();

    const profile = buttonByLabel(tree, 'Edit your profile');

    expect(profile.props.accessibilityRole).toBe('button');
  });

  it('should open the Profile modal when the row is tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Edit your profile').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/profile');
  });

  it('should no longer surface the link/unlink actions on the Settings page', () => {
    const tree = render();

    const link = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Link my contact card',
    );

    expect(link).toHaveLength(0);
  });
});

describe('Settings ▸ Connections ▸ Email', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSetSetting.mockClear();
    mockEmailPicker.props = null;
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Email row as an accessible button', () => {
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');

    expect(email.props.accessibilityRole).toBe('button');
  });

  it('should show Choose as the value when no email app has been picked yet', () => {
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');
    const chooseLabel = email.findAll((n) => n.props.children === 'Choose');

    expect(chooseLabel.length).toBeGreaterThan(0);
  });

  it('should show the stored client name as the value once one is chosen', () => {
    mockSettingsMap[EMAIL_CLIENT_SETTING_KEY] = 'gmail';
    const tree = render();

    const email = buttonByLabel(tree, 'Choose your email app');
    const nameLabel = email.findAll((n) => n.props.children === 'Gmail');

    expect(nameLabel.length).toBeGreaterThan(0);
  });

  it('should open the email-app picker when the row is tapped', () => {
    const tree = render();

    expect(mockEmailPicker.props?.visible).toBe(false);

    act(() => {
      buttonByLabel(tree, 'Choose your email app').props.onPress();
    });

    expect(mockEmailPicker.props?.visible).toBe(true);
  });

  it('should persist the chosen email app when a client is selected', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Choose your email app').props.onPress();
    });
    act(() => {
      mockEmailPicker.props?.onSelect('gmail');
    });

    expect(mockSetSetting).toHaveBeenCalledWith(EMAIL_CLIENT_SETTING_KEY, 'gmail');
    expect(mockEmailPicker.props?.visible).toBe(false);
  });
});

describe('Settings ▸ Your data ▸ Connect sources row (desktop consolidation)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    mockPush.mockClear();
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should keep the Connect sources row on web (desktop)', () => {
    (Platform as { OS: string }).OS = 'web';

    const tree = render();
    const connectSources = tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Connect sources',
    );

    expect(connectSources.length).toBeGreaterThan(0);
  });
});

describe('Settings ▸ Your data ▸ Sync devices row', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    mockPush.mockClear();
    delete (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should surface the Sync devices row on web (desktop)', () => {
    (Platform as { OS: string }).OS = 'web';

    const tree = render();
    const syncDevices = tree.root.findAll(
      (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Sync devices',
    );

    expect(syncDevices.length).toBeGreaterThan(0);
  });

  it('should request the native Sync overlay (bump the host counter) on web, not navigate', () => {
    (Platform as { OS: string }).OS = 'web';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Sync devices').props.onPress();
    });

    const counter = (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;

    expect(counter).toBe(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should navigate to the /sync-devices route on native (never touches the host counter)', () => {
    (Platform as { OS: string }).OS = 'ios';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Sync devices').props.onPress();
    });

    const counter = (window as unknown as { __dunbarSyncRequests?: number }).__dunbarSyncRequests;

    expect(mockPush).toHaveBeenCalledWith('/sync-devices');
    expect(counter).toBeUndefined();
  });
});

describe('Settings ▸ Replay tips', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockSetSetting.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should surface the Replay tips row as an accessible button', () => {
    const tree = render();

    const replay = buttonByLabel(tree, 'Replay tips');

    expect(replay.props.accessibilityRole).toBe('button');
  });

  it('should launch the full first-run flow (welcome in first-run mode) when tapped', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    expect(mockReplace).toHaveBeenCalledWith('/onboarding/welcome');
  });

  it('should not use the return-to-Settings replay mode (no entry=settings param)', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    const settingsEntryNav = [...mockPush.mock.calls, ...mockReplace.mock.calls].filter(
      ([arg]) => typeof arg === 'object' && arg?.params?.entry === 'settings',
    );

    expect(settingsEntryNav).toHaveLength(0);
  });

  it('should reset onboarding_complete so the flow behaves like a fresh first run', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Replay tips').props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('onboarding_complete', '0');
  });
});

/** Walk up from a node until an ancestor exposes an `onPress` handler. */
const pressableAncestor = (node: ReactTestInstance | null): ReactTestInstance | null => {
  let current = node;
  while (current && typeof current.props.onPress !== 'function') current = current.parent;
  return current;
};

describe('Settings ▸ Re-sort circles', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockResortCircles.mockClear();
  });

  it('should surface the Re-sort circles row as an accessible button', () => {
    const tree = render();

    const resort = buttonByLabel(tree, 'Re-sort circles');

    expect(resort.props.accessibilityRole).toBe('button');
  });

  it('should not re-sort until the confirm dialog is accepted', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Re-sort circles').props.onPress();
    });

    // Opening the confirm dialog alone must not run the sort.
    expect(mockResortCircles).not.toHaveBeenCalled();
  });

  it('should call the existing resortCirclesByQuota once the confirm is accepted', () => {
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Re-sort circles').props.onPress();
    });
    const confirmLabel = tree.root.find(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Re-sort',
    );
    const confirmBtn = pressableAncestor(confirmLabel);
    act(() => {
      confirmBtn?.props.onPress();
    });

    expect(mockResortCircles).toHaveBeenCalledTimes(1);
  });
});

/** Find text nodes whose (string) children contain `substr`. */
const textIncludes = (tree: TestRenderer.ReactTestRenderer, substr: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.props.children === 'string' && n.props.children.includes(substr));

describe('Settings ▸ Import history', () => {
  beforeEach(() => {
    mockImportEvents = [];
  });

  afterEach(() => {
    mockImportEvents = [];
  });

  it('should show the empty state when there are no past imports', () => {
    const tree = render();

    const empty = textIncludes(tree, 'No imports yet.');

    expect(empty.length).toBeGreaterThan(0);
  });

  it('should always show the re-import reassurance note', () => {
    const tree = render();

    const note = textIncludes(tree, 'Re-importing is safe');

    expect(note.length).toBeGreaterThan(0);
  });

  it('should list a past import with its friendly source label and count summary', () => {
    mockImportEvents = [
      { id: 'ie_1', source: 'meta', createdAt: Date.now(), addedCount: 42, updatedCount: 3 },
    ];

    const tree = render();

    const label = textIncludes(tree, 'Instagram & Facebook');
    const summary = textIncludes(tree, '42 added · 3 updated');

    expect(label.length).toBeGreaterThan(0);
    expect(summary.length).toBeGreaterThan(0);
  });

  it('should omit the count summary for an import with no known counts', () => {
    mockImportEvents = [
      { id: 'ie_2', source: 'whatsapp', createdAt: Date.now(), addedCount: null, updatedCount: null },
    ];

    const tree = render();

    const label = textIncludes(tree, 'WhatsApp');
    const addedText = textIncludes(tree, 'added');

    expect(label.length).toBeGreaterThan(0);
    expect(addedText).toHaveLength(0);
  });

  it('should not show the empty state once at least one import exists', () => {
    mockImportEvents = [
      { id: 'ie_3', source: 'spreadsheet', createdAt: Date.now(), addedCount: 5, updatedCount: 0 },
    ];

    const tree = render();

    const empty = textIncludes(tree, 'No imports yet.');

    expect(empty).toHaveLength(0);
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` + `elevation: 4` uniquely
 * identify a lifted grouped setting section once the style array is flattened.
 */
function liftedSurfaceCount(tree: TestRenderer.ReactTestRenderer): number {
  return tree.root.findAll((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;
}

describe('Settings ▸ light-mode section contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift the grouped setting sections in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render();

    // Several grouped sections (Profile, Assistant, Your data, Notifications, …),
    // each a lifted card-like container on the Settings background.
    expect(liftedSurfaceCount(tree)).toBeGreaterThan(1);
  });

  it('should leave the grouped setting sections flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render();

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
