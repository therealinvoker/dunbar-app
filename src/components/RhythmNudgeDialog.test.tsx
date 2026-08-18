/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { RHYTHM_NUDGE_DESCRIPTION, RHYTHM_NUDGE_LABEL } from '@/lib/rhythm-nudge';

import { RhythmNudgeDialog } from './RhythmNudgeDialog';

// The dialog reads theme-aware styles via `use-theme`, which transitively pulls
// in the SQLite-backed db; stub it to the no-db path so these tests don't need a
// native binding. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The stored settings this dialog SHARES with Settings ▸ Reach-out rhythm.
// Reads come from the reactive hook, writes go through the repository — capture
// both so a test can prove the two entry points touch the same `paused` flag.
const mockSettingsMap: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
}));

const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

// Rescheduling the OS notification is native I/O; capture the call so the
// "muting takes effect immediately" contract can be asserted without
// expo-notifications.
const mockSyncDailyNudge = jest.fn();
jest.mock('@/lib/notifications', () => ({
  syncDailyNudgeFromSettings: () => mockSyncDailyNudge(),
}));

function render(ui: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(ui);
  });
  return tree;
}

const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((n) => n.props.children === text).length > 0;

const switchByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  );

const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];

/** Flip the switch and let the write + reschedule microtasks settle. */
async function toggle(tree: TestRenderer.ReactTestRenderer): Promise<void> {
  await act(async () => {
    switchByLabel(tree, RHYTHM_NUDGE_LABEL).props.onPress();
  });
}

describe('RhythmNudgeDialog', () => {
  beforeEach(() => {
    mockSetSetting.mockClear();
    mockSyncDailyNudge.mockClear();
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should render nothing while hidden', () => {
    const tree = render(<RhythmNudgeDialog visible={false} onClose={jest.fn()} />);

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('should lead with the setting name and the SAME description Settings shows', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const heading = hasText(tree, RHYTHM_NUDGE_LABEL);
    const description = hasText(tree, RHYTHM_NUDGE_DESCRIPTION);

    expect(heading).toBe(true);
    expect(description).toBe(true);
  });

  it('should default the switch to On for a fresh install with no stored paused flag', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, RHYTHM_NUDGE_LABEL);
    const state = hasText(tree, 'On');

    expect(nudge.props.accessibilityState.checked).toBe(true);
    expect(state).toBe(true);
  });

  it('should show a user who is already paused in Settings as Off', () => {
    mockSettingsMap.paused = '1';

    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, RHYTHM_NUDGE_LABEL);
    const state = hasText(tree, 'Off');

    expect(nudge.props.accessibilityState.checked).toBe(false);
    expect(state).toBe(true);
  });

  it('should mute by writing the same stored paused flag Settings writes', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggle(tree);

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '1');
  });

  it('should un-mute by clearing that same stored flag', async () => {
    mockSettingsMap.paused = '1';
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggle(tree);

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '0');
  });

  it('should reflect a mute written elsewhere (Settings) on the next read', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    const before = switchByLabel(tree, RHYTHM_NUDGE_LABEL).props.accessibilityState.checked;

    mockSettingsMap.paused = '1';
    await act(async () => {
      tree.update(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    });

    const after = switchByLabel(tree, RHYTHM_NUDGE_LABEL).props.accessibilityState.checked;

    expect(before).toBe(true);
    expect(after).toBe(false);
  });

  it('should re-apply the notification schedule after the write so muting takes effect at once', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggle(tree);

    expect(mockSyncDailyNudge).toHaveBeenCalledTimes(1);
    expect(mockSetSetting.mock.invocationCallOrder[0]).toBeLessThan(
      mockSyncDailyNudge.mock.invocationCallOrder[0],
    );
  });

  it('should dismiss when Done is pressed', () => {
    const onClose = jest.fn();
    const tree = render(<RhythmNudgeDialog visible onClose={onClose} />);

    act(() => {
      buttonByLabel(tree, 'Done')!.props.onPress();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('should dismiss on a backdrop tap and on hardware back', () => {
    const onClose = jest.fn();
    const tree = render(<RhythmNudgeDialog visible onClose={onClose} />);

    const modal = tree.root.find((n) => typeof n.props.onRequestClose === 'function');
    const backdrop = tree.root.findAll((n) => n.props.onPress === onClose)[0];
    act(() => {
      modal.props.onRequestClose();
      backdrop.props.onPress();
    });

    expect(onClose).toHaveBeenCalledTimes(2);
  });

  // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so
  // the accessibility contract is asserted structurally — the control is a
  // switch named for the setting that reports its own checked state, the
  // dismiss action is a labelled button, and the decorative On/Off echo is
  // hidden so it isn't announced twice.
  it('should expose accessible roles, labels, and state on every control', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, RHYTHM_NUDGE_LABEL);
    const done = buttonByLabel(tree, 'Done');
    const stateEcho = tree.root.find((n) => n.props.children === 'On');

    expect(nudge.props.accessibilityRole).toBe('switch');
    expect(nudge.props.accessibilityLabel).toBe(RHYTHM_NUDGE_LABEL);
    expect(nudge.props.accessibilityState).toEqual({ checked: true, disabled: false });
    expect(done?.props.accessibilityRole).toBe('button');
    expect(stateEcho.props.accessibilityElementsHidden).toBe(true);
    expect(stateEcho.props.importantForAccessibility).toBe('no');
  });
});
