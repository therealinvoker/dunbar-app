/// <reference types="jest" />
import { Dimensions } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import {
  REACH_OUT_RHYTHM_DESCRIPTION,
  REACH_OUT_RHYTHM_LABEL,
} from '@/lib/reach-out-rhythm';
import {
  REACH_OUT_NUDGE_LABEL,
  RHYTHM_NUDGE_DESCRIPTION,
  RHYTHM_NUDGE_LABEL,
} from '@/lib/rhythm-nudge';

import { RhythmNudgeDialog, rhythmListMaxHeight } from './RhythmNudgeDialog';

// The dialog reads theme-aware styles and the circle registry via `use-theme`,
// which transitively pulls in the SQLite-backed db; stub it to the no-db path so
// the built-in circles resolve without a native binding. `jest.mock` is hoisted
// above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The state this dialog SHARES with Settings ▸ Reach-out rhythm: the stored
// `paused` flag (settings table) and the per-circle cadence (circle registry).
// Capture both sides so a test can prove the two entry points touch the same
// state rather than parallel copies.
const mockSettingsMap: Record<string, string | undefined> = {};
let mockCadenceDays: Record<string, number> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) => mockSettingsMap[key],
  useCadenceDays: () => mockCadenceDays,
}));

const mockSetSetting = jest.fn();
const mockSetCadenceDaysForCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  setCadenceDaysForCircle: (...args: unknown[]) => mockSetCadenceDaysForCircle(...args),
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

// `deep: false` stops at the outermost match, so a Pressable and the host View it
// renders (which inherits the same accessibility props) count once, not twice.
const buttons = (
  tree: TestRenderer.ReactTestRenderer,
  test: (n: ReactTestInstance) => boolean,
): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityRole === 'button' && test(n), { deep: false });

const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined => buttons(tree, (n) => n.props.accessibilityLabel === label)[0];

/** Every chip button belonging to one circle's cadence row, by accessible name. */
const chipsFor = (tree: TestRenderer.ReactTestRenderer, circleLabel: string): string[] =>
  buttons(
    tree,
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      (n.props.accessibilityLabel as string).startsWith(`${circleLabel}: `),
  ).map((n) => n.props.accessibilityLabel as string);

const textInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => typeof n.props.onChangeText === 'function');

/** Flip the master switch and let the write + reschedule microtasks settle. */
async function toggleNudge(tree: TestRenderer.ReactTestRenderer): Promise<void> {
  await act(async () => {
    switchByLabel(tree, REACH_OUT_NUDGE_LABEL).props.onPress();
  });
}

// A circle row measures 137px in a real web export (a label line plus a wrapped
// chip ladder), so these heights are quoted in rows where that's what matters.
describe('rhythmListMaxHeight', () => {
  it('should give a phone more rows than the old flat 300px cap did', () => {
    const onPhone = rhythmListMaxHeight(667);

    expect(onPhone).toBeGreaterThan(300);
  });

  it('should grow with the viewport, so a desktop window is not sized like a phone', () => {
    const phone = rhythmListMaxHeight(667);
    const desktop = rhythmListMaxHeight(1080);

    expect(desktop).toBeGreaterThan(phone);
  });

  it('should leave a part-row showing rather than ending on a clean row boundary', () => {
    const visibleRows = rhythmListMaxHeight(667) / 137;

    expect(visibleRows % 1).toBeGreaterThan(0.1);
  });

  it('should leave backdrop above and below so the card still reads as an overlay', () => {
    const viewportHeight = 860;

    const cardHeight = rhythmListMaxHeight(viewportHeight) + 126;

    expect(cardHeight).toBeLessThan(viewportHeight * 0.85);
  });

  it('should never collapse the list on a very short viewport', () => {
    const tiny = rhythmListMaxHeight(320);

    // Two rows: a cramped list still beats one with nothing in view.
    expect(tiny).toBeGreaterThanOrEqual(300);
  });
});

describe('RhythmNudgeDialog', () => {
  beforeEach(() => {
    mockSetSetting.mockClear();
    mockSetCadenceDaysForCircle.mockClear();
    mockSyncDailyNudge.mockClear();
    mockCadenceDays = {};
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should render nothing while hidden', () => {
    const tree = render(<RhythmNudgeDialog visible={false} onClose={jest.fn()} />);

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('should lead with one line naming the switch, not a heading above it', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const label = hasText(tree, REACH_OUT_NUDGE_LABEL);
    const settingsChrome = [
      REACH_OUT_RHYTHM_LABEL,
      REACH_OUT_RHYTHM_DESCRIPTION,
      RHYTHM_NUDGE_LABEL,
      RHYTHM_NUDGE_DESCRIPTION,
    ].filter((text) => hasText(tree, text));

    expect(label).toBe(true);
    expect(settingsChrome).toEqual([]);
  });

  it('should name the switch on screen with the same words it announces', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, REACH_OUT_NUDGE_LABEL);

    expect(nudge).toBeDefined();
    expect(hasText(tree, nudge.props.accessibilityLabel)).toBe(true);
  });

  it('should default the switch to On for a fresh install with no stored paused flag', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, REACH_OUT_NUDGE_LABEL);

    expect(nudge.props.accessibilityState.checked).toBe(true);
  });

  it('should show a user who is already paused in Settings as Off', () => {
    mockSettingsMap.paused = '1';

    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, REACH_OUT_NUDGE_LABEL);

    expect(nudge.props.accessibilityState.checked).toBe(false);
  });

  it('should mute by writing the same stored paused flag Settings writes', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggleNudge(tree);

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '1');
  });

  it('should un-mute by clearing that same stored flag', async () => {
    mockSettingsMap.paused = '1';
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggleNudge(tree);

    expect(mockSetSetting).toHaveBeenCalledWith('paused', '0');
  });

  it('should reflect a mute written elsewhere (Settings) on the next read', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    const before = switchByLabel(tree, REACH_OUT_NUDGE_LABEL).props.accessibilityState.checked;

    mockSettingsMap.paused = '1';
    await act(async () => {
      tree.update(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    });

    const after = switchByLabel(tree, REACH_OUT_NUDGE_LABEL).props.accessibilityState.checked;

    expect(before).toBe(true);
    expect(after).toBe(false);
  });

  it('should re-apply the notification schedule after the mute write so it takes effect at once', async () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    await toggleNudge(tree);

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

    // Match on identity so we land on THIS card's modal, not the Custom prompt's
    // (which is mounted-but-hidden alongside it and closes to its own handler).
    const modal = tree.root.findAll((n) => n.props.onRequestClose === onClose, { deep: false })[0];
    const backdrop = tree.root.findAll((n) => n.props.onPress === onClose, { deep: false })[0];
    act(() => {
      modal.props.onRequestClose();
      backdrop.props.onPress();
    });

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('RhythmNudgeDialog ▸ per-circle cadence', () => {
  beforeEach(() => {
    mockSetSetting.mockClear();
    mockSetCadenceDaysForCircle.mockClear();
    mockSyncDailyNudge.mockClear();
    mockCadenceDays = {};
    for (const key of Object.keys(mockSettingsMap)) delete mockSettingsMap[key];
  });

  it('should offer a cadence row per circle, Never through the preset ladder plus Custom', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const inner = chipsFor(tree, 'Inner');

    expect(inner).toEqual([
      'Inner: never',
      'Inner: every 3 days',
      'Inner: every 7 days',
      'Inner: every 14 days',
      'Inner: every 30 days',
      'Inner: every 60 days',
      'Inner: every 90 days',
      'Inner: every 180 days',
      'Inner: every 365 days',
      'Inner: custom number of days',
    ]);
  });

  it('should write a preset straight through the repository call Settings uses', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    act(() => {
      buttonByLabel(tree, 'Inner: every 14 days')!.props.onPress();
    });

    expect(mockSetCadenceDaysForCircle).toHaveBeenCalledWith('inner', 14);
  });

  it('should write Never as a zero interval for that circle', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    act(() => {
      buttonByLabel(tree, 'Inner: never')!.props.onPress();
    });

    expect(mockSetCadenceDaysForCircle).toHaveBeenCalledWith('inner', 0);
  });

  it('should mark the chip matching the cadence stored for that circle as selected', () => {
    mockCadenceDays = { inner: 30 };

    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const selected = buttonByLabel(tree, 'Inner: every 30 days');
    const unselected = buttonByLabel(tree, 'Inner: every 7 days');

    expect(selected?.props.accessibilityState.selected).toBe(true);
    expect(unselected?.props.accessibilityState.selected).toBe(false);
  });

  it('should reflect a cadence written elsewhere (Settings) with no refetch', async () => {
    mockCadenceDays = { inner: 7 };
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    const before = buttonByLabel(tree, 'Inner: every 7 days')?.props.accessibilityState.selected;

    // What a Settings write looks like from here: the registry moves, and the
    // shared `useCadenceDays` read reports the new value on the next render.
    mockCadenceDays = { inner: 90 };
    await act(async () => {
      tree.update(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    });

    const stale = buttonByLabel(tree, 'Inner: every 7 days')?.props.accessibilityState.selected;
    const fresh = buttonByLabel(tree, 'Inner: every 90 days')?.props.accessibilityState.selected;

    expect(before).toBe(true);
    expect(stale).toBe(false);
    expect(fresh).toBe(true);
  });

  it('should summarize a circle cadence the same way Settings does', () => {
    mockCadenceDays = { inner: 30 };

    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const summary = hasText(tree, '30d · about monthly');

    expect(summary).toBe(true);
  });

  it('should swap this card for the Custom prompt rather than stacking two modals', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    act(() => {
      buttonByLabel(tree, 'Inner: custom number of days')!.props.onPress();
    });

    expect(hasText(tree, 'Custom rhythm')).toBe(true);
    expect(hasText(tree, REACH_OUT_NUDGE_LABEL)).toBe(false);
  });

  it('should name the circle in the Custom prompt', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    act(() => {
      buttonByLabel(tree, 'Inner: custom number of days')!.props.onPress();
    });

    expect(hasText(tree, 'Days between reach-outs for Inner.')).toBe(true);
  });

  it('should save a typed custom interval for the circle it was opened from', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    act(() => {
      buttonByLabel(tree, 'Inner: custom number of days')!.props.onPress();
    });

    act(() => {
      textInput(tree).props.onChangeText('21');
    });
    act(() => {
      buttonByLabel(tree, 'Save')!.props.onPress();
    });

    expect(mockSetCadenceDaysForCircle).toHaveBeenCalledWith('inner', 21);
  });

  it('should return to this card when the Custom prompt is cancelled, writing nothing', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);
    act(() => {
      buttonByLabel(tree, 'Inner: custom number of days')!.props.onPress();
    });

    act(() => {
      buttonByLabel(tree, 'Cancel')!.props.onPress();
    });

    expect(hasText(tree, REACH_OUT_NUDGE_LABEL)).toBe(true);
    expect(mockSetCadenceDaysForCircle).not.toHaveBeenCalled();
  });

  it('should cap the circle list height so a long registry scrolls instead of overflowing', () => {
    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const scroller = tree.root.find(
      (n) => typeof n.props.contentContainerStyle === 'object' && n.props.contentContainerStyle,
    );
    const flat = Object.assign({}, ...[scroller.props.style].flat().filter(Boolean)) as {
      maxHeight?: number;
    };

    expect(flat.maxHeight).toBe(rhythmListMaxHeight(Dimensions.get('window').height));
  });

  // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so the
  // accessibility contract is asserted structurally — the master control is a
  // switch named for the setting that reports its own checked state, every cadence
  // chip is a button named "<circle>: <interval>" reporting whether it's the
  // selected one, and the dismiss action is a labelled button.
  it('should expose accessible roles, labels, and state on every control', () => {
    mockCadenceDays = { inner: 7 };

    const tree = render(<RhythmNudgeDialog visible onClose={jest.fn()} />);

    const nudge = switchByLabel(tree, REACH_OUT_NUDGE_LABEL);
    const chip = buttonByLabel(tree, 'Inner: every 7 days');
    const done = buttonByLabel(tree, 'Done');
    const unnamedButtons = buttons(tree, (n) => !n.props.accessibilityLabel);

    expect(nudge.props.accessibilityRole).toBe('switch');
    expect(nudge.props.accessibilityState).toEqual({ checked: true, disabled: false });
    expect(chip?.props.accessibilityState).toEqual({ selected: true });
    expect(done?.props.accessibilityRole).toBe('button');
    expect(unnamedButtons).toHaveLength(0);
  });
});
