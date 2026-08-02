/// <reference types="jest" />
import { Keyboard, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CircleList } from '@/components/CircleList';
import { DarkColors, LightColors } from '@/constants/theme';
import type { SharedContactEntry } from '@/lib/incoming-contact';

import NewContact, {
  CIRCLE_OPTIONS_MAX_HEIGHT,
  CIRCLE_OPTIONS_SCROLL_ID,
  circleOptionsScrollbarCss,
} from './new-contact';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path. `jest.mock` is
// hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture navigation so we can assert the sheet closes on save.
const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack }),
  useLocalSearchParams: () => ({}),
}));

// Stub the two repository entry points the screen calls directly, plus the two
// theme reads `use-theme` pulls from the same module (never called at render).
// `mock`-prefixed names are allowed inside a jest.mock factory.
const mockCreateManual = jest.fn();
const mockSetCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  createOrRestoreManualPerson: (input: unknown) => mockCreateManual(input),
  setCircle: (id: string, circle: string) => mockSetCircle(id, circle),
  getSettingSync: () => null,
  setSetting: jest.fn(),
}));

// The import orchestrator (dedupe/merge/suppression) is exercised in its own
// unit test; here we only assert the picked-save branch routes THROUGH it. The
// restore copy is the real pure helper so the assertions below pin the actual
// user-visible string.
const mockImportPicked = jest.fn();
jest.mock('@/lib/incoming-contact', () => ({
  importPickedContact: (entry: unknown) => mockImportPicked(entry),
  restoredContactMessage: (name: string) => `Restored ${name.trim().split(/\s+/)[0]} and their history`,
  circleNotAppliedMessage: (name: string, circleLabel: string) =>
    `Added ${name.trim().split(/\s+/)[0]}, but couldn't move them to ${circleLabel} — try from their profile`,
}));

// Control what the native picker hands back without a live picker.
const mockPick = jest.fn();
jest.mock('@/hooks/use-contact-picker', () => ({
  useContactPicker: () => ({ pickContact: mockPick, picking: false }),
}));

// The add-location capture (soft-ask + GPS stamp) has its own hook/component
// tests; here we only assert the manual-save path invokes it. A null modal keeps
// the tree's button set unchanged so the save-button finder stays unambiguous.
const mockCaptureForNewContact = jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined);
jest.mock('@/hooks/use-added-location', () => ({
  useAddedLocation: () => ({
    captureForNewContact: mockCaptureForNewContact,
    primingModal: null,
  }),
}));

// Capture the app-wide success toast so we can assert a successful save fires it.
// The real store is a pure module; mocking just the trigger keeps the assertion
// focused on the save paths (the toast component/hook are tested on their own).
const mockShowSuccessToast = jest.fn();
const mockShowErrorToast = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (message: string) => mockShowSuccessToast(message),
  showErrorToast: (message: string) => mockShowErrorToast(message),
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

// Circle segments are the only buttons carrying an `accessibilityState.selected`.
// They render in CIRCLE_KEYS order, so index 0 is "Inner" (a non-Network ring).
const circleSegments = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityState !== undefined &&
      typeof n.props.accessibilityState.selected === 'boolean',
  );

const pickedEntry: SharedContactEntry = {
  id: 'contact_OS-9',
  name: 'Jane Doe',
  phone: '5551234567',
  email: 'jane@example.com',
  photoUri: undefined,
  note: undefined,
};

describe('NewContact', () => {
  // Capture the task the picked-save path defers via `requestAnimationFrame` so
  // tests can assert the sheet closes BEFORE the heavy import runs, then run the
  // deferred work on demand.
  let deferredTask: (() => void) | null;

  beforeEach(() => {
    mockReplace.mockClear();
    mockBack.mockClear();
    mockCreateManual.mockReset();
    mockSetCircle.mockReset();
    mockImportPicked.mockReset();
    mockPick.mockReset();
    mockCaptureForNewContact.mockReset().mockResolvedValue(undefined);
    mockShowSuccessToast.mockClear();
    mockShowErrorToast.mockClear();

    deferredTask = null;
    jest
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(((cb: FrameRequestCallback) => {
        deferredTask = () => cb(0);
        return 0;
      }) as typeof requestAnimationFrame);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should create a manual person and close the sheet onto the new person', async () => {
    mockCreateManual.mockResolvedValue({ id: 'manual_1' });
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
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added New');
    // The manual add kicks off the best-effort "where I added them" capture.
    expect(mockCaptureForNewContact).toHaveBeenCalledWith('manual_1');
  });

  it('should NOT run the add-location capture for the picked-from-Contacts path', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ personId: 'srv_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    // Imported contacts are intentionally excluded from the add-location stamp.
    expect(mockCaptureForNewContact).not.toHaveBeenCalled();
  });

  it('should greet by the single-token name when there is no surname', async () => {
    mockCreateManual.mockResolvedValue({ id: 'manual_2' });
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('Madonna');
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added Madonna');
  });

  it('should NOT fire the success toast when a manual create fails to return an id', async () => {
    mockCreateManual.mockResolvedValue({});
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('New Person');
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockShowSuccessToast).not.toHaveBeenCalled();
  });

  it('should close the sheet immediately on a picked save, BEFORE the heavy import runs', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    // The sheet pops back the instant the button is tapped — the import is only
    // scheduled, not yet run, so a slow rescore can never freeze the dismiss.
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockImportPicked).not.toHaveBeenCalled();
    expect(deferredTask).toBeInstanceOf(Function);
    // The confirmation fires optimistically at the dismiss — before the deferred
    // import runs — so it never waits on the rescore.
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added Jane');
    expect(mockShowSuccessToast).toHaveBeenCalledTimes(1);
  });

  it('should route the picked contact through the import orchestrator once interactions settle', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    // Dedupe/merge/suppression are still exercised — the save just defers them.
    expect(mockImportPicked).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'contact_OS-9', name: 'Jane Doe', email: 'jane@example.com' }),
    );
    expect(mockCreateManual).not.toHaveBeenCalled();
  });

  it('should apply an explicitly-chosen ring to the resolved survivor in the deferred import', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    // Pick the first (non-Network) ring so the survivor gets an explicit circle.
    act(() => {
      circleSegments(tree)[0].props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    expect(mockSetCircle).toHaveBeenCalledWith('survivor_1', 'inner');
  });

  /**
   * THE journey that failed in production, end to end at the screen: a person the
   * user had deleted is re-added from the contact picker and filed into Inner.
   *
   * It broke because the import resolved the survivor with a lookup that only
   * sees VISIBLE people, so a matched-but-hidden person came back as `undefined`,
   * the ring guard fell through, and an empty catch made sure nobody ever found
   * out. Nothing covered the whole path, so each piece looked fine alone.
   */
  it('should apply the chosen ring to a person the add RESTORED, not just an ordinary survivor', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({
      parsed: 1,
      added: 0,
      // The import path now hands back the restored person's own id — the lookup
      // that used to run here could not have seen them.
      personId: 'person_previously_hidden',
      restoredName: 'Jane Doe',
    });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    act(() => {
      circleSegments(tree)[0].props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    expect(mockSetCircle).toHaveBeenCalledWith('person_previously_hidden', 'inner');
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should TELL the user when a chosen ring could not be applied', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 0, personId: undefined });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    act(() => {
      circleSegments(tree)[0].props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    // Silence here is what let the original bug hide for days.
    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(mockShowErrorToast).toHaveBeenCalledWith(
      "Added Jane, but couldn't move them to Inner — try from their profile",
    );
  });

  it('should report a ring write that throws instead of swallowing it', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    mockSetCircle.mockRejectedValue(new Error('db is gone'));
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    act(() => {
      circleSegments(tree)[0].props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    expect(mockShowErrorToast).toHaveBeenCalledWith(
      "Added Jane, but couldn't move them to Inner — try from their profile",
    );
  });

  it('should stay quiet when the ring was left at the Network default', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 0, personId: undefined });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    // Network is where the import lands everyone anyway, so there is no failed
    // choice to report and no reason to alarm the user.
    expect(mockShowErrorToast).not.toHaveBeenCalled();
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
    await act(async () => {
      deferredTask?.();
    });

    // The sheet always closes to the list; a no-survivor import applies no ring.
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockSetCircle).not.toHaveBeenCalled();
  });

  it('should confirm a RESTORE rather than a plain add when the picked contact was deleted before', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({
      parsed: 1,
      added: 1,
      personId: 'survivor_1',
      restoredName: 'Ron Lake',
    });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    // Re-adding someone the user had deleted must never look like it did nothing:
    // the optimistic "Added Jane" is followed by an explicit restore confirmation.
    expect(mockShowSuccessToast).toHaveBeenNthCalledWith(1, 'Added Jane');
    expect(mockShowSuccessToast).toHaveBeenNthCalledWith(2, 'Restored Ron and their history');
  });

  it('should not raise a restore confirmation for an ordinary picked add', async () => {
    mockPick.mockResolvedValue(pickedEntry);
    mockImportPicked.mockResolvedValue({ parsed: 1, added: 1, personId: 'survivor_1' });
    const tree = render();

    await act(async () => {
      await pickButton(tree).props.onPress();
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });
    await act(async () => {
      deferredTask?.();
    });

    expect(mockShowSuccessToast).toHaveBeenCalledTimes(1);
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Added Jane');
  });

  it('should confirm a RESTORE when a manual add brings back a deleted person', async () => {
    mockCreateManual.mockResolvedValue({ id: 'p1', restoredName: 'Ron Lake' });
    const tree = render();

    act(() => {
      nameInput(tree).props.onChangeText('Ron Lake');
    });
    await act(async () => {
      await saveButton(tree).props.onPress();
    });

    // The restored person's own row is the destination — not an empty duplicate.
    expect(mockReplace).toHaveBeenCalledWith('/person/p1');
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Restored Ron and their history');
  });

  it('should re-enable the save button after a save resolves (saving lock released)', async () => {
    mockCreateManual.mockResolvedValue({ id: 'manual_1' });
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

  it('should render the name/phone/email fields and a save action that is reachable once named', () => {
    const tree = render();

    const inputs = tree.root.findAll(
      (n) => typeof n.props.onChangeText === 'function' && typeof n.props.placeholder === 'string',
    );
    const placeholders = inputs.map((n) => n.props.placeholder);
    const disabledBeforeName = saveButton(tree).props.disabled;

    act(() => {
      nameInput(tree).props.onChangeText('New Person');
    });

    const disabledAfterName = saveButton(tree).props.disabled;

    // Name, Phone, and Email inputs are all present (matched by their placeholders).
    expect(placeholders).toEqual(expect.arrayContaining(['Full name', 'Add phone', 'Add email']));
    // The primary "Add contact" action gates on a name, then becomes reachable.
    expect(disabledBeforeName).toBe(true);
    expect(disabledAfterName).toBe(false);
  });

  it('should render every circle as a row in the vertical picker', () => {
    const tree = render();

    const segments = circleSegments(tree);

    // The built-in five (Inner … Network) with no db seeded under Jest.
    expect(segments).toHaveLength(5);
  });

  it('should default the circle selection to Network', () => {
    const tree = render();

    const segments = circleSegments(tree);
    const selectedStates = segments.map((s) => s.props.accessibilityState.selected);

    // Network is the last row; nothing else starts selected.
    expect(selectedStates).toEqual([false, false, false, false, true]);
  });

  it('should move the selection to the tapped circle', () => {
    const tree = render();

    act(() => {
      circleSegments(tree)[0].props.onPress();
    });

    const selectedStates = circleSegments(tree).map((s) => s.props.accessibilityState.selected);

    // Tapping Inner (index 0) selects it and clears Network.
    expect(selectedStates).toEqual([true, false, false, false, false]);
  });

  it('should hide the intake New Friends circle from the picker', () => {
    const tree = render();

    // The screen filters the intake circle out of the options it offers.
    const list = tree.root.findByType(CircleList);
    const segmentLabels = circleSegments(tree).map((s) => s.props.accessibilityLabel);

    expect(list.props.excludeKeys).toContain('new');
    expect(segmentLabels.some((label: string) => label.includes('New Friends'))).toBe(false);
  });

  it('should cap the circle options list to a scrollable ~3-row height', () => {
    const tree = render();

    const scroller = tree.root.findAll((n) => n.props.id === CIRCLE_OPTIONS_SCROLL_ID)[0];
    const flat = StyleSheet.flatten(scroller.props.style);

    // A long circle registry scrolls in-place instead of pushing the form off-screen.
    expect(flat.maxHeight).toBe(CIRCLE_OPTIONS_MAX_HEIGHT);
  });

  it('should theme the circle-options scrollbar to follow the active palette', () => {
    const darkCss = circleOptionsScrollbarCss(DarkColors);
    const lightCss = circleOptionsScrollbarCss(LightColors);

    // Scoped by the ScrollView's id, with both the standard property and the
    // WebKit pseudo-element following the palette's `borderStrong` token.
    expect(darkCss).toContain(`#${CIRCLE_OPTIONS_SCROLL_ID}::-webkit-scrollbar`);
    expect(darkCss).toContain(`scrollbar-color: ${DarkColors.borderStrong} transparent`);
    expect(lightCss).toContain(`scrollbar-color: ${LightColors.borderStrong} transparent`);
  });
});
