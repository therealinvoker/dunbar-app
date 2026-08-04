/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CIRCLE_COLOR_PRESETS } from '@/lib/circles';

import NewCircle, { NEW_CIRCLE_DIALOG_MAX_WIDTH } from './new-circle';

// The intro subtitle removed in this change; kept here so a test can prove it no
// longer renders anywhere in the tree.
const REMOVED_INTRO_COPY =
  'Give it a name, pick a color, choose where it sits, and set how often you want to reach out. It shows up everywhere your circles do.';

// Step 2 embeds the real share flow. Stub it so the "advance to share step"
// behavior is assertable by props (circle key + label + embedded) without pulling
// the share flow's crypto / relay effects into this screen's test.
const mockShareView = jest.fn();
jest.mock('@/app/share-circle', () => ({
  ShareCircleView: (props: Record<string, unknown>) => {
    mockShareView(props);
    return null;
  },
}));

// The web dialog resolves to its NATIVE stub (renders null) under jest's module
// resolution, so stand it in with a pass-through that renders children and
// captures props — this exercises the web path (Platform.OS = 'web') and lets a
// test assert the widened `maxWidth` that fits the rhythm chips on one row.
const mockDialog = jest.fn();
jest.mock('@/components/Dialog', () => ({
  Dialog: (props: { children?: unknown }) => {
    mockDialog(props);
    return props.children as never;
  },
}));

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so `useCircles`
// falls back to the built-in rings (mirrors the new-contact screen test).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture navigation so we can assert the dialog closes on a successful create.
const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack, canGoBack: () => true }),
}));

// Stub the one repository entry point the screen calls (addCircle), plus the two
// theme reads `use-theme` pulls from the same module (never called at render).
const mockAddCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  addCircle: (input: unknown) => mockAddCircle(input),
  getSettingSync: () => null,
  setSetting: jest.fn(),
}));

// Capture the app-wide success toast so a successful create can be asserted.
const mockShowSuccessToast = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (message: string) => mockShowSuccessToast(message),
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
        <NewCircle />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// The name field is the only text input on the form.
const nameInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll((n) => typeof n.props.onChangeText === 'function')[0];

// The color swatches are the only buttons carrying an `accessibilityState.selected`.
const colorSwatches = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityState !== undefined &&
      typeof n.props.accessibilityState.selected === 'boolean',
  );

// The primary "Create circle" action: the only button-role handle carrying an
// `accessibilityState.disabled` flag (the swatches use `.selected`).
const createButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityState !== undefined &&
      typeof n.props.accessibilityState.disabled === 'boolean',
  )[0];

// The primary "Create circle" and secondary "Create shared circle" actions are
// found by their accessibility labels (both carry an `accessibilityState.disabled`).
const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

// Every string node in the tree, joined — lets a test prove removed copy is gone.
const allText = (tree: TestRenderer.ReactTestRenderer): string =>
  JSON.stringify(tree.toJSON());

describe('NewCircle', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockAddCircle.mockReset();
    mockShowSuccessToast.mockClear();
    mockShareView.mockClear();
    mockDialog.mockClear();
  });

  it('should render the name field, a color swatch for every preset, and the primary action', () => {
    const tree = render();

    const name = nameInput(tree);
    const swatches = colorSwatches(tree);
    const create = createButton(tree);

    expect(name).toBeDefined();
    expect(swatches).toHaveLength(CIRCLE_COLOR_PRESETS.length);
    expect(create).toBeDefined();
  });

  it('should keep the primary action disabled until a name is entered', () => {
    const tree = render();

    const disabledBeforeName = createButton(tree).props.accessibilityState.disabled;

    act(() => {
      nameInput(tree).props.onChangeText('Work');
    });

    const disabledAfterName = createButton(tree).props.accessibilityState.disabled;

    expect(disabledBeforeName).toBe(true);
    expect(disabledAfterName).toBe(false);
  });

  it('should create the circle and close the dialog when the primary action is pressed', async () => {
    mockAddCircle.mockResolvedValue('work');
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('Work');
    });
    await act(async () => {
      await createButton(tree).props.onPress();
    });

    expect(mockAddCircle).toHaveBeenCalledWith(expect.objectContaining({ label: 'Work' }));
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added Work');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('should NOT render the removed intro subtitle copy', () => {
    const tree = render();

    const text = allText(tree);

    expect(text).not.toContain(REMOVED_INTRO_COPY);
    // The heading itself stays.
    expect(text).toContain('circle');
  });

  it('should offer BOTH a personal "Create circle" and a "Create shared circle" action', () => {
    const tree = render();

    const create = buttonByLabel(tree, 'Create circle');
    const createShared = buttonByLabel(tree, 'Create shared circle');

    expect(create).toBeDefined();
    expect(createShared).toBeDefined();
  });

  it('should create the circle then advance to the embedded share step when "Create shared circle" is pressed', async () => {
    mockAddCircle.mockResolvedValue('work');
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('Work');
    });
    // Step 1: the share step has not been entered yet.
    expect(mockShareView).not.toHaveBeenCalled();

    await act(async () => {
      await buttonByLabel(tree, 'Create shared circle').props.onPress();
    });

    // The circle is created (same as step 1) and the SAME modal advances to the
    // embedded share flow for that new circle — no navigation away.
    expect(mockAddCircle).toHaveBeenCalledWith(expect.objectContaining({ label: 'Work' }));
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added Work');
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockShareView).toHaveBeenCalledWith(
      expect.objectContaining({ circle: 'work', label: 'Work', embedded: true }),
    );
  });

  it('should widen the desktop dialog so the reach-out rhythm chips fit one row', () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    try {
      render();

      const dialogProps = mockDialog.mock.calls.at(-1)?.[0] as { maxWidth?: number };

      expect(dialogProps.maxWidth).toBe(NEW_CIRCLE_DIALOG_MAX_WIDTH);
      // Wider than the default fullHeight card (520) so all 8 chips sit on one line.
      expect(NEW_CIRCLE_DIALOG_MAX_WIDTH).toBeGreaterThan(520);
    } finally {
      Platform.OS = originalOS;
    }
  });
});
