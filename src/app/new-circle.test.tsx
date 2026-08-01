/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CIRCLE_COLOR_PRESETS } from '@/lib/circles';

import NewCircle from './new-circle';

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

describe('NewCircle', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockAddCircle.mockReset();
    mockShowSuccessToast.mockClear();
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
});
