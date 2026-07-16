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
  // The Profile section re-reads the linked contact on focus; keep it inert.
  useFocusEffect: () => {},
}));

// Drive the linked-contact-card state without touching expo-contacts.
const mockLinkedState = { contactId: '', notFound: false };
const mockLinkMyContact = jest.fn();
const mockClearUserContactId = jest.fn();
const mockRefreshLinkedContactName = jest.fn();
jest.mock('@/hooks/use-linked-contact', () => ({
  useLinkedContact: () => mockLinkedState,
  linkMyContact: (...args: unknown[]) => mockLinkMyContact(...args),
  clearUserContactId: (...args: unknown[]) => mockClearUserContactId(...args),
  refreshLinkedContactName: (...args: unknown[]) => mockRefreshLinkedContactName(...args),
}));

const mockSettingsMap: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
  useCadenceDays: () => ({}),
  useDuplicateCandidates: () => ({ clusters: [], loading: false }),
}));

// Persisting settings is I/O; capture the writes so we can assert the Rhythm
// Nudge toggle maps ON/OFF back to the stored `paused` flag.
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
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

describe('Settings ▸ Profile ▸ Link my contact card', () => {
  beforeEach(() => {
    mockLinkedState.contactId = '';
    mockLinkedState.notFound = false;
    mockLinkMyContact.mockReset();
    mockClearUserContactId.mockReset();
    mockRefreshLinkedContactName.mockReset();
  });

  it('should surface a "Link my contact card" row when nothing is linked', () => {
    const tree = render();

    const link = buttonByLabel(tree, 'Link my contact card');

    expect(link.props.accessibilityRole).toBe('button');
  });

  it('should present the native picker when the link row is tapped', async () => {
    mockLinkMyContact.mockResolvedValue({ status: 'cancelled' });
    const tree = render();

    await act(async () => {
      buttonByLabel(tree, 'Link my contact card').props.onPress();
    });

    expect(mockLinkMyContact).toHaveBeenCalledTimes(1);
  });

  it('should offer Refresh and Unlink actions once a card is linked', () => {
    mockLinkedState.contactId = 'OS-42';
    const tree = render();

    const refresh = buttonByLabel(tree, 'Refresh from contact');
    const unlink = buttonByLabel(tree, 'Unlink contact card');

    expect(refresh.props.accessibilityRole).toBe('button');
    expect(unlink.props.accessibilityRole).toBe('button');
  });

  it('should clear the linked id (keeping the name) when Unlink is tapped', () => {
    mockLinkedState.contactId = 'OS-42';
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Unlink contact card').props.onPress();
    });

    expect(mockClearUserContactId).toHaveBeenCalledTimes(1);
  });

  it('should show a subtle "no longer found" note when the linked contact is missing', () => {
    mockLinkedState.contactId = 'OS-42';
    mockLinkedState.notFound = true;
    const tree = render();

    const note = tree.root.findAll(
      (n) =>
        typeof n.props.children === 'string' &&
        n.props.children.includes('Contact no longer found'),
    );

    expect(note.length).toBeGreaterThan(0);
  });
});
