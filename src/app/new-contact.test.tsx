/// <reference types="jest" />
import { Keyboard } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { SharedContactEntry } from '@/lib/incoming-contact';

import NewContact from './new-contact';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path. `jest.mock` is
// hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture navigation so we can assert the sheet closes on save.
const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack }),
}));

// Stub the two repository entry points the screen calls directly, plus the two
// theme reads `use-theme` pulls from the same module (never called at render).
// `mock`-prefixed names are allowed inside a jest.mock factory.
const mockCreateManual = jest.fn();
const mockSetCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  createManualPerson: (input: unknown) => mockCreateManual(input),
  setCircle: (id: string, circle: string) => mockSetCircle(id, circle),
  getSettingSync: () => null,
  setSetting: jest.fn(),
}));

// The import orchestrator (dedupe/merge/suppression) is exercised in its own
// unit test; here we only assert the picked-save branch routes THROUGH it.
const mockImportPicked = jest.fn();
jest.mock('@/lib/incoming-contact', () => ({
  importPickedContact: (entry: unknown) => mockImportPicked(entry),
}));

// Control what the native picker hands back without a live picker.
const mockPick = jest.fn();
jest.mock('@/hooks/use-contact-picker', () => ({
  useContactPicker: () => ({ pickContact: mockPick, picking: false }),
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
        <NewContact />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// The screen renders via react-test-renderer (no RTL), so match on the rendered
// accessibility/handler props like the other screen tests rather than by type.
const nameInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll((n) => typeof n.props.onChangeText === 'function')[0];

const pickButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === 'Choose from iPhone Contacts' &&
      typeof n.props.onPress === 'function',
  )[0];

// The save button is the only button-role handle without an a11y label (the
// pick button) or selected state (the circle segments).
const saveButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      !n.props.accessibilityLabel &&
      n.props.accessibilityState === undefined,
  )[0];

const pickedEntry: SharedContactEntry = {
  id: 'contact_OS-9',
  name: 'Jane Doe',
  phone: '5551234567',
  email: 'jane@example.com',
  photoUri: undefined,
  note: undefined,
};

describe('NewContact', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockCreateManual.mockReset();
    mockSetCircle.mockReset();
    mockImportPicked.mockReset();
    mockPick.mockReset();
  });

  it('should create a manual person and close the sheet onto the new person', async () => {
    mockCreateManual.mockResolvedValue('manual_1');
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('New Person');
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(mockCreateManual).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Person' }));
    expect(mockReplace).toHaveBeenCalledWith('/person/manual_1');
    expect(mockImportPicked).not.toHaveBeenCalled();
  });

  it('should route a picked contact through the import orchestrator and close the sheet', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(mockImportPicked).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'contact_OS-9', name: 'Jane Doe', email: 'jane@example.com' }),
    );
    expect(mockCreateManual).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/person/survivor_1');
  });

  it('should still close the sheet when a picked import resolves no survivor', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 0, personId: undefined });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('should re-enable the save button after a save resolves (saving lock released)', async () => {
    mockCreateManual.mockResolvedValue('manual_1');
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('New Person');
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(saveButton(tree).props.disabled).toBe(false);
  });

  it('should dismiss the keyboard when opening the contact picker', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    mockPick.mockResolvedValue(null);
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });

    expect(dismiss).toHaveBeenCalled();

    dismiss.mockRestore();
  });

  it('should be a clean no-op when the picker is cancelled', async () => {
    mockPick.mockResolvedValue(null);
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });

    expect(mockImportPicked).not.toHaveBeenCalled();
    expect(nameInput(tree).props.value).toBe('');
  });
});
