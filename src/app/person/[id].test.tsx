/// <reference types="jest" />
import {
  AccessibilityInfo,
  InteractionManager,
  Linking,
  Modal,
  Platform,
  StyleSheet,
} from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { AssistantSparkle } from '@/components/AssistantSparkle';
import { Button } from '@/components/Button';
import { CirclePicker } from '@/components/CirclePicker';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContactsWritebackPrompt } from '@/components/ContactsWritebackPrompt';
import { PrimaryEmailPicker } from '@/components/PrimaryEmailPicker';
import type { InfoRequest, Person } from '@/data/types';
import { CONTACTS_WRITEBACK_PROMPT_SEEN_KEY } from '@/lib/contacts-writeback-prompt';
import { formatPhonePretty } from '@/lib/format';
import { getUndoDebugEvents } from '@/lib/undo-debug';

import PersonDetail from './[id]';

// No worklets runtime under Jest — stub the tiny reanimated surface the screen
// and the wiggle hook touch. `Animated.View` is a transparent passthrough so
// the wrapped circle button still renders.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => children },
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedStyle: (factory: () => object) => factory(),
  withTiming: (toValue: number) => toValue,
  withDelay: (_delay: number, animation: number) => animation,
  withSequence: (...steps: number[]) => steps[steps.length - 1] ?? 0,
}));

// The theme + data hooks reach through the repository to the SQLite-backed db,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Desktop presents the family picker inside the web Popover (portaled to
// <body>). Jest's native preset resolves `@/components/Popover` to the null
// stub, so the web-path family tests below would render nothing. Point the
// module at the REAL web implementation and stub react-dom's portal to render
// inline (mirroring Popover.test.tsx) so the node renderer can drive it. Native
// suites take the Modal branch and never touch Popover, so this is inert there.
jest.mock('react-dom', () => ({
  createPortal: (node: React.ReactNode) => node,
}));
jest.mock('@/components/Popover', () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- resolve the web impl for the desktop-path tests
  Popover: require('@/components/Popover/Popover.web').Popover,
}));

// The web side panel is platform-resolved to a null stub under Jest's native
// preset, so mock it to an observable passthrough. Rendering its children only
// when `visible` lets the web-drawer tests assert the panel opens (and stays
// mounted) around both the loading placeholder and the resolved content. Native
// tests never hit the `Platform.OS === 'web'` branch, so this is inert for them.
jest.mock('@/components/SidePanel', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    SidePanel: ({ visible, children, label }: { visible: boolean; children: React.ReactNode; label: string }) =>
      visible ? React.createElement(View, { accessibilityLabel: `SidePanel:${label}` }, children) : null,
  };
});

// Shared (pooled) circles are folded into the circle picker; the hook has its own
// tests (usePersonSharedCircles), so stub it here to controllable links + toggle so
// this screen suite can assert the picker wiring without any shared-circle/db work.
// `mock`-prefixed names are allowed inside the hoisted jest.mock factory.
const mockToggleSharedCircle = jest.fn();
let mockSharedCircleLinks: {
  sharedCircleId: string;
  name: string;
  isMember: boolean;
  localCircleKey?: string;
  onThisDevice?: boolean;
}[] = [];
jest.mock('@/hooks/use-person-shared-circles', () => ({
  usePersonSharedCircles: () => ({
    links: mockSharedCircleLinks,
    toggle: mockToggleSharedCircle,
    ready: true,
  }),
}));

// The "Change photo" flow reuses the system image picker + the avatar-storage
// localizer; both hit native, so stub them. `mock`-prefixed names are allowed
// inside the hoisted factory.
const mockLaunchImageLibrary = jest.fn();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunchImageLibrary(...args),
}));

const mockPersistPhoto = jest.fn();
jest.mock('@/lib/avatar-storage', () => ({
  persistContactPhoto: (...args: unknown[]) => mockPersistPhoto(...args),
}));

const mockRouterBack = jest.fn();
const mockRouterPush = jest.fn();
// The route the card is presented at (drives personDetailHref: overlay vs normal). Default to the
// normal in-app person route; overlay-specific tests can reassign this before rendering.
let mockPathname = '/person/p1';
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => ({ back: mockRouterBack, push: mockRouterPush }),
  usePathname: () => mockPathname,
}));

// Stub the repository entry points the screen and shared hooks call. `mock`-
// prefixed names are allowed inside the hoisted jest.mock factory.
const mockSetCircle = jest.fn((_id: string, _circle: string) => Promise.resolve());
const mockSetNote = jest.fn((_id: string, _note: string) => Promise.resolve());
const mockSetPrimaryEmail = jest.fn((_id: string, _email: string) => Promise.resolve());
const mockAddEmail = jest.fn((_id: string, _value: string) => Promise.resolve());
const mockEditEmail = jest.fn((_id: string, _current: string, _next: string) => Promise.resolve());
const mockRemoveEmail = jest.fn((_id: string, _value: string) => Promise.resolve());
const mockSetPersonPhoto = jest.fn((_id: string, _photoUri: string | undefined) => Promise.resolve());
// Deleting from the detail screen goes through the undo-capturing hide, so the
// root-mounted toast can offer a real reversal after the screen navigates away.
const mockHideUndo = { personId: 'p1', addedSuppressionKeys: ['phone:5551234567'], wasHidden: false };
const mockHideContactWithUndo = jest.fn((_id: string) => Promise.resolve(mockHideUndo));
const mockUndoHide = jest.fn((_undo: unknown) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  addTouchpoint: jest.fn(),
  hideContactWithUndo: (id: string) => mockHideContactWithUndo(id),
  undoHide: (undo: unknown) => mockUndoHide(undo),
  setCircle: (id: string, circle: string) => mockSetCircle(id, circle),
  setContactDetail: jest.fn(),
  setPrimaryEmail: (id: string, email: string) => mockSetPrimaryEmail(id, email),
  addEmail: (id: string, value: string) => mockAddEmail(id, value),
  editEmail: (id: string, current: string, next: string) => mockEditEmail(id, current, next),
  removeEmail: (id: string, value: string) => mockRemoveEmail(id, value),
  setNote: (id: string, note: string) => mockSetNote(id, note),
  setPersonName: jest.fn(),
  setPersonPhoto: (id: string, photoUri: string | undefined) => mockSetPersonPhoto(id, photoUri),
  setBirthday: jest.fn(),
  setMailingAddress: jest.fn(),
  deleteRelationship: (id: string) => mockDeleteRelationship(id),
  addRelationship: (...args: unknown[]) => mockAddRelationship(...args),
  linkRelationship: (...args: unknown[]) => mockLinkRelationship(...args),
  updateRelationshipType: (...args: unknown[]) => mockUpdateRelationshipType(...args),
  setRelationshipBirthday: (...args: unknown[]) => mockSetRelationshipBirthday(...args),
  addTags: (...args: unknown[]) => mockAddTags(...args),
  removeTag: (...args: unknown[]) => mockRemoveTag(...args),
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  getSettingSync: () => undefined,
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));
const mockDeleteRelationship = jest.fn();
// The contacts write-back opt-in trigger reads/writes the seen flag through these settings entry
// points; default the read to "unset" so the trigger suite drives it explicitly.
const mockGetSetting = jest.fn((..._args: unknown[]) => Promise.resolve<string | undefined>(undefined));
const mockSetSetting = jest.fn((..._args: unknown[]) => Promise.resolve());

// The write-back opt-in modal only fires inside the desktop shell and probes the desktop bridge for the
// current enabled state. Default OFF-desktop so the trigger is inert for every other suite; the
// dedicated trigger suite flips `mockIsDesktopShell` / `mockWritebackEnabled`.
let mockIsDesktopShell = false;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktopShell,
  desktopRailInset: () => 0,
  DESKTOP_RAIL_WIDTH: 188,
}));

let mockWritebackEnabled = false;
const mockEnableContactsWriteback = jest.fn((..._args: unknown[]) =>
  Promise.resolve({ ok: true, enabled: true }),
);
// The edit handlers fire the silent per-person auto-sync after saving; capture the calls so the tests
// can assert it's invoked with the person id (and, off-desktop, that the bridge wrapper stays inert).
const mockAutoSyncContactsWriteback = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock('@/lib/contacts-writeback-bridge', () => ({
  isContactsWritebackEnabled: () => Promise.resolve(mockWritebackEnabled),
  enableContactsWriteback: (...args: unknown[]) => mockEnableContactsWriteback(...args),
  autoSyncContactsWriteback: (...args: unknown[]) => mockAutoSyncContactsWriteback(...args),
}));
const mockAddRelationship = jest.fn((..._args: unknown[]) => Promise.resolve(null));
const mockLinkRelationship = jest.fn((..._args: unknown[]) => Promise.resolve(null));
const mockUpdateRelationshipType = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockSetRelationshipBirthday = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockAddTags = jest.fn((..._args: unknown[]) => Promise.resolve([]));
const mockRemoveTag = jest.fn((..._args: unknown[]) => Promise.resolve());

// Reach-out is exercised in its own hook test; here it's inert except for the
// handlers whose wiring the screen owns (long-press → the in-app compose sheet).
const mockReachOut = jest.fn();
const mockReachOutCompose = jest.fn();
jest.mock('@/hooks/use-reach-out', () => ({
  useReachOut: () => ({
    reachOut: mockReachOut,
    reachOutCompose: mockReachOutCompose,
    dialog: null,
  }),
}));

// The Assistant launcher has its own hook test; keep it inert here.
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

// The Undo offer lives in the ROOT-mounted toast (this screen pops back the
// moment the delete commits), so capture what the screen hands that store.
const mockShowUndoToast = jest.fn((_message: string, _undo: () => void) => {});
jest.mock('@/hooks/use-undo-toast', () => ({
  showUndoToast: (message: string, undo: () => void) => mockShowUndoToast(message, undo),
}));

const mockPerson: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: undefined,
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  intervalDays: 30,
  contactNote: undefined,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

// The screen reads the person via `usePersonStatus`, which reports both the
// resolved value and whether the first lookup is still in flight. Default to a
// resolved, present person; the loading / not-found cases flip these per test.
let mockPersonValue: Person | undefined = mockPerson;
let mockPersonLoading = false;
// The pending-request status line reads every info request for the person; tests
// drive this list to cover the no-request / outstanding / answered cases.
let mockInfoRequests: InfoRequest[] = [];
// Extra contact points (read-only secondary phones/emails) are surfaced from
// their own hook; default to none so the header/contact card renders the
// primary rows only. Tests that care drive this list explicitly.
let mockContactPoints: ReturnType<typeof makeContactPoint>[] = [];
// Family/relationship rows live in the contact card (below Notes); default to none
// so the Add affordance alone shows unless a test drives this list explicitly.
let mockRelationships: ReturnType<typeof makeRelationship>[] = [];
// The people list backs the "link an existing person" search; default to none.
let mockPeople: Person[] = [];
// Free-form tags surface in the Tags card; default to none so the empty-state prompt
// shows unless a test drives this list explicitly.
let mockTags: { tag: string; source: string | null }[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePersonStatus: () => ({ value: mockPersonValue, loading: mockPersonLoading }),
  useInfoRequestsForPerson: () => mockInfoRequests,
  useContactPoints: () => mockContactPoints,
  useRelationships: () => mockRelationships,
  usePeople: () => mockPeople,
  useTags: () => mockTags,
}));

const makeRelationship = (overrides: Record<string, unknown> = {}) => ({
  id: 'rel_p1_jamie_wife',
  personId: 'p1',
  name: 'Jamie',
  normalizedName: 'jamie',
  relationship: 'wife',
  relatedPersonId: null as string | null,
  birthdayMonth: null as number | null,
  birthdayDay: null as number | null,
  birthdayYear: null as number | null,
  source: 'assistant',
  createdAt: 1,
  ...overrides,
});

const makeContactPoint = (overrides: Record<string, unknown> = {}) => ({
  id: 'cp1',
  personId: 'p1',
  kind: 'phone' as const,
  value: '5559990000',
  label: undefined as string | undefined,
  isPrimary: false,
  ...overrides,
});

const makeInfoRequest = (overrides: Partial<InfoRequest> = {}): InfoRequest => ({
  id: 'ir1',
  personId: 'p1',
  token: 'tok_abcdef',
  fields: ['mailing_address'],
  medium: 'text',
  status: 'pending',
  // Defaults to a CONFIRMED-sent request (the common badge case). A
  // preview-minted-but-unsent row is exercised explicitly with `sent: false`.
  sent: true,
  sentAt: Date.now(),
  expiresAt: Date.now() + 1_000_000,
  ...overrides,
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <PersonDetail />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// The "Circle" row in the contact card doubles as the picker launcher: it's the only
// button whose label announces the current circle and invites a tap to change it.
const circleRow = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Circle: ') &&
      typeof n.props.onPress === 'function',
  )[0];

// A pressable row inside the open CirclePicker whose accessibility label contains `needle` — used
// to drive the shared-circle rows through their real press handler rather than the picker's props.
const pickerRowMatching = (
  tree: TestRenderer.ReactTestRenderer,
  needle: string,
): ReactTestInstance =>
  tree.root.findByType(CirclePicker).findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.includes(needle) &&
      typeof n.props.onPress === 'function',
  )[0];

// The stop-sharing confirmation (distinct from the remove-from-Dunbar one).
const unshareDialog = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) => n.type === ConfirmDialog && n.props.confirmLabel === 'Stop sharing',
  )[0];

// The contact card's row labels in RENDER order, so a test can assert where a row sits
// relative to its neighbours (Circle must lead, above Phone).
const CONTACT_ROW_LABELS = new Set(['Circle', 'Phone', 'Email', 'Address', 'Birthday', 'Notes']);
const contactLabelsInOrder = (tree: TestRenderer.ReactTestRenderer): string[] => {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      if (CONTACT_ROW_LABELS.has(node)) out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === 'object') walk((node as { children?: unknown }).children);
  };
  walk(tree.toJSON());
  return out;
};

describe('PersonDetail circle row', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should render the circle as the first contact-card row, above Phone', () => {
    const tree = render();

    const labels = contactLabelsInOrder(tree);

    expect(labels[0]).toBe('Circle');
    expect(labels.indexOf('Circle')).toBeLessThan(labels.indexOf('Phone'));
  });

  it('should no longer render the circle as a bare badge under the name', () => {
    const tree = render();

    // The old header badge was a lone pill with no label beside it. The relocated control is a
    // labelled contact row, so the launcher itself now renders the "Circle" label.
    const rowTexts = circleRow(tree)
      .findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);

    expect(rowTexts).toContain('Circle');
  });

  it('should pair a "Circle" label with a right-aligned circle name', () => {
    const tree = render();

    const row = circleRow(tree);
    const valueWrap = row.findAll(
      (n) => StyleSheet.flatten(n.props.style)?.justifyContent === 'flex-end',
    )[0];
    const pillLabels = valueWrap
      .findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);

    expect(contactLabelsInOrder(tree)).toContain('Circle');
    expect(pillLabels).toContain('Inner');
  });
});

describe('PersonDetail circle picker', () => {
  beforeEach(() => {
    mockSetCircle.mockClear();
    // Keep the first-run wiggle inert so it never schedules async work in tests.
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should keep the circle picker closed until the circle badge is tapped', () => {
    const tree = render();

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(false);
    expect(picker.props.current).toBe('inner');
  });

  it('should open the circle picker when the circle badge is tapped', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(true);
  });

  // TEMPORARY (picker-latency diagnostic). The press stamps the clock the picker's
  // own `open`/`ready` lines are measured against, so without it the log can't tell
  // a slow button from a slow sheet. Delete with the probes themselves.
  it('should stamp the launcher press so the picker can report its open as a delta', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });

    const lines = getUndoDebugEvents().map((e) => e.line);

    expect(lines).toContain('PICKER press');
    expect(lines.filter((line) => line.startsWith('PICKER open')).at(-1)).toMatch(
      /^PICKER open \+\d+ms n=\d+$/,
    );
  });

  it('should apply the picked circle optimistically via setCircle', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });

    // The write is deferred off the interaction frame so the picker close + the
    // optimistic pill paint first. Capture the deferred task instead of running
    // it, so we can prove the badge updates and the picker closes before any
    // store round-trip — then drain it to confirm the write still lands.
    const deferred: (() => void)[] = [];
    const spy = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') deferred.push(task as () => void);
        return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
      });

    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('close');
    });

    // The badge reflects the optimistic pick immediately and the picker closes,
    // before the deferred write has run.
    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(circleRow(tree).props.accessibilityLabel).toBe('Circle: Close. Tap to change.');
    expect(tree.root.findByType(CirclePicker).props.visible).toBe(false);

    // Once interactions drain, the deferred write lands.
    act(() => {
      deferred.forEach((t) => t());
    });
    expect(mockSetCircle).toHaveBeenCalledWith('p1', 'close');

    spy.mockRestore();
  });

  // The reported "after picking I need to tap the launcher twice" bug. The tap was
  // being eaten by the outgoing sheet rather than lost in state, but the state
  // machine has to be sound too: one press after a pick must reopen, and the log
  // must show that press being honoured rather than a swallowed one.
  it('should reopen the picker on the FIRST launcher tap after a circle was picked', () => {
    const tree = render();
    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('close');
    });
    const closedAfterPick = tree.root.findByType(CirclePicker).props.visible;

    act(() => {
      circleRow(tree).props.onPress();
    });

    const lines = getUndoDebugEvents().map((e) => e.line);
    expect(closedAfterPick).toBe(false);
    expect(tree.root.findByType(CirclePicker).props.visible).toBe(true);
    // Honoured, not `PICKER press ignored (…)` — and no ghost tap in between.
    expect(lines.filter((line) => line.startsWith('PICKER press')).at(-1)).toBe('PICKER press');
  });

  it('should close and show the new circle the moment an option is tapped, before any write', () => {
    const tree = render();
    act(() => {
      circleRow(tree).props.onPress();
    });
    // Hold the deferred write so this proves the tap feels instant on its own,
    // with nothing having round-tripped through the store yet.
    const deferred: (() => void)[] = [];
    const spy = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') deferred.push(task as () => void);
        return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
      });

    // Drive the real option row, so the picker's own select handler runs.
    act(() => {
      pickerRowMatching(tree, 'Close').props.onPress();
    });

    const lines = getUndoDebugEvents().map((e) => e.line);
    expect(tree.root.findByType(CirclePicker).props.visible).toBe(false);
    expect(circleRow(tree).props.accessibilityLabel).toBe('Circle: Close. Tap to change.');
    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(lines).toContain('PICKER close reason=select');
    expect(lines.some((line) => line.startsWith('PICKER select close'))).toBe(true);

    spy.mockRestore();
  });

  it('should be a no-op when the already-current circle is picked', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('inner');
    });

    expect(mockSetCircle).not.toHaveBeenCalled();
  });
});

// Shared (pooled) circles were folded OUT of a standalone "Shared circles" card
// and INTO the circle picker, so one place manages all circle membership. These
// assert the standalone card is gone and that the picker receives the shared
// links + the COPY-TO-POOL toggle (never a personal-circle reassignment).
describe('PersonDetail shared circles in the picker', () => {
  beforeEach(() => {
    mockSetCircle.mockClear();
    // reset, not clear: one test below installs an implementation that mutates the links, and
    // `mockClear` would leave it in place for every test after it.
    mockToggleSharedCircle.mockReset();
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
      { sharedCircleId: 'sc-b', name: 'Soccer', isMember: false },
    ];
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    mockSharedCircleLinks = [];
    jest.restoreAllMocks();
  });

  it('should no longer render the standalone "Shared circles" card', () => {
    const tree = render();

    // The old card's hint ("Tap a circle to share <Name> with its members.") is
    // the load-bearing string that only the removed standalone card rendered.
    const showsOldCard = hasText(tree, 'Tap a circle to share');

    expect(showsOldCard).toBe(false);
  });

  it('should hand the picker the shared circle links so shared membership is visible there', () => {
    const tree = render();

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.sharedCircles).toBe(mockSharedCircleLinks);
    expect(typeof picker.props.onToggleShared).toBe('function');
  });

  it('should contribute to the pool (not reassign the personal circle) when a shared circle is toggled', () => {
    const tree = render();

    // Relocated control, same action: tapping a shared circle in the picker must
    // invoke the copy-to-pool toggle the old card used — NOT setCircle.
    act(() => {
      tree.root.findByType(CirclePicker).props.onToggleShared('sc-b', true);
    });

    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-b', true);
    expect(mockSetCircle).not.toHaveBeenCalled();
  });

  it('should confirm before withdrawing, naming the circle and promising the personal circle is kept', () => {
    const tree = render();

    act(() => {
      tree.root.findByType(CirclePicker).props.onToggleShared('sc-a', false);
    });

    const confirm = unshareDialog(tree);
    const picker = tree.root.findByType(CirclePicker);

    // Nothing is withdrawn on the tap alone, and the picker steps aside for the dialog
    // (two sibling Modals can't both present on iOS).
    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
    expect(picker.props.visible).toBe(false);
    expect(confirm.props.visible).toBe(true);
    expect(confirm.props.message).toContain('Book club');
    expect(confirm.props.message).toMatch(/stays in your Inner circle/i);
  });

  it('should withdraw ONLY the pooled contribution once the removal is confirmed', () => {
    const tree = render();

    act(() => {
      tree.root.findByType(CirclePicker).props.onToggleShared('sc-a', false);
    });
    act(() => {
      unshareDialog(tree).props.onConfirm();
    });

    // The withdraw runs against exactly that circle, and the friend's PERSONAL circle is never
    // touched — removing a pooled contribution is not a circle reassignment.
    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-a', false);
    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(circleRow(tree).props.accessibilityLabel).toContain('Circle: Inner');
  });

  it('should withdraw nothing when the removal is cancelled', () => {
    const tree = render();

    act(() => {
      tree.root.findByType(CirclePicker).props.onToggleShared('sc-a', false);
    });
    act(() => {
      unshareDialog(tree).props.onCancel();
    });

    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
    expect(unshareDialog(tree).props.visible).toBe(false);
  });

  // REGRESSION GUARD for `77a87b9` ("I moved a contact to the VCs shared group and they fully
  // MOVED"): contributing someone to a shared pool is a COPY. These drive the real rendered rows
  // rather than poking the picker's props, so the whole tap path is covered.
  it('should add to the pool and leave the personal circle alone', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to add').props.onPress();
    });

    // The pooled contribution is made…
    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-b', true);
    // …and `people.circle` is never rewritten — not by this screen, and not by the hook (whose add
    // path only reads the person and writes a contribution row).
    expect(mockSetCircle).not.toHaveBeenCalled();
    // The Circle row still reports the SAME personal circle, now alongside the pool.
    expect(circleRow(tree).props.accessibilityLabel).toContain('Circle: Inner');
  });

  it('should add without a confirmation — adding to a pool is reversible and additive', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to add').props.onPress();
    });

    // Only the destructive direction (removing someone from everyone else's pool) asks first.
    expect(unshareDialog(tree).props.visible).toBe(false);
  });

  it('should remove from the pool and leave the personal circle alone', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to remove them from it').props.onPress();
    });
    act(() => {
      unshareDialog(tree).props.onConfirm();
    });

    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-a', false);
    expect(mockSetCircle).not.toHaveBeenCalled();
    expect(circleRow(tree).props.accessibilityLabel).toContain('Circle: Inner');
  });

  // Shared membership is a multi-select toggle — a friend can sit in several pools — so dismissing
  // the picker after every tap forced a reopen per pool. Only a personal-circle pick (a real move,
  // and a deliberate commit) and the picker's own Cancel close it now.
  it('should stay open after adding to a pool, so several can be toggled in one sitting', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to add').props.onPress();
    });

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(true);
  });

  it('should reopen onto the picker when the stop-sharing confirmation is cancelled', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to remove them from it').props.onPress();
    });
    act(() => {
      unshareDialog(tree).props.onCancel();
    });

    const picker = tree.root.findByType(CirclePicker);

    // Backing out of the confirmation returns the user where they were, mid-triage.
    expect(picker.props.visible).toBe(true);
    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
  });

  // The exact sequence the user reported closing the picker: ✓ Remove → Stop sharing. The confirm
  // has to leave the picker up with that row flipped back to + Add, and must never route through
  // the picker's own dismiss.
  it('should stay open after a confirmed removal, with the row flipped back to + Add', () => {
    // Reflect the withdrawal in the hook's links so the row's real re-render can be asserted,
    // rather than trusting a static fixture to represent post-removal state.
    mockToggleSharedCircle.mockImplementation((sharedCircleId: string, next: boolean) => {
      mockSharedCircleLinks = mockSharedCircleLinks.map((l) =>
        l.sharedCircleId === sharedCircleId ? { ...l, isMember: next } : l,
      );
    });

    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      pickerRowMatching(tree, 'Tap to remove them from it').props.onPress();
    });
    act(() => {
      unshareDialog(tree).props.onConfirm();
    });

    const picker = tree.root.findByType(CirclePicker);

    expect(picker.props.visible).toBe(true);
    expect(mockToggleSharedCircle).toHaveBeenCalledWith('sc-a', false);
    // The row is now an add affordance — the withdrawal landed and the picker is still usable.
    // `visible` still true is the observable proof the dismiss path never ran; it's the only thing
    // the picker's `onCancel` does.
    expect(pickerRowMatching(tree, 'Tap to add')).toBeDefined();
  });

  it('should still close on a personal-circle pick and on Cancel', () => {
    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onSelect('close');
    });

    const afterMove = tree.root.findByType(CirclePicker);

    expect(afterMove.props.visible).toBe(false);

    act(() => {
      circleRow(tree).props.onPress();
    });
    act(() => {
      tree.root.findByType(CirclePicker).props.onCancel();
    });

    const afterCancel = tree.root.findByType(CirclePicker);

    expect(afterCancel.props.visible).toBe(false);
  });

  it('should not add anyone into a pool this device has not joined', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-z', name: 'Cabin crew', isMember: false, onThisDevice: false },
    ];

    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });

    const offers = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Cabin crew') &&
        typeof n.props.onPress === 'function',
    );

    expect(offers).toHaveLength(0);
    expect(mockToggleSharedCircle).not.toHaveBeenCalled();
    expect(mockSetCircle).not.toHaveBeenCalled();
  });

  // The row NAMES the pool ("Book club") rather than saying the bare word "Shared" — which pool a
  // friend is contributed to is the useful fact, and it's the one the old badge threw away.
  it('should name the shared circle on the Circle row while the friend is pooled into it', () => {
    const tree = render();

    const label = circleRow(tree).props.accessibilityLabel;

    expect(label).toBe('Circle: Inner. Shared into Book club. Tap to change.');
    expect(hasText(tree, 'Book club')).toBe(true);
  });

  it('should NOT badge the Circle row as Shared when the friend is in no shared circle', () => {
    mockSharedCircleLinks = [{ sharedCircleId: 'sc-b', name: 'Soccer', isMember: false }];

    const tree = render();

    const label = circleRow(tree).props.accessibilityLabel;

    expect(label).toBe('Circle: Inner. Tap to change.');
  });
});

// Issue 2 edge cases: several pools at once, and a pool this device knows about only by mapping.
describe('PersonDetail Circle row shared pills', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    mockSharedCircleLinks = [];
    jest.restoreAllMocks();
  });

  it('should name the first pool and count the rest when a friend is in several', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-a', name: 'VCs', isMember: true },
      { sharedCircleId: 'sc-b', name: 'Book club', isMember: true },
      { sharedCircleId: 'sc-c', name: 'Soccer', isMember: true },
    ];

    const tree = render();

    const label = circleRow(tree).props.accessibilityLabel;

    // Visually: "VCs" + "+2". The reader still hears all three.
    expect(hasText(tree, 'VCs')).toBe(true);
    expect(hasText(tree, '+2')).toBe(true);
    expect(label).toBe('Circle: Inner. Shared into VCs, Book club, Soccer. Tap to change.');
  });

  it('should ignore a shared circle this device has never joined', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-c', name: 'Cabin crew', isMember: true, onThisDevice: false },
    ];

    const tree = render();

    const label = circleRow(tree).props.accessibilityLabel;

    // No contribution can exist in a circle we never joined, so the row says nothing about it
    // rather than claiming a membership the device can't back up.
    expect(label).toBe('Circle: Inner. Tap to change.');
    expect(hasText(tree, 'Cabin crew')).toBe(false);
  });

  it('should fall back to "Shared" for a pool with no usable name', () => {
    mockSharedCircleLinks = [{ sharedCircleId: 'sc-d', name: '   ', isMember: true }];

    const tree = render();

    const label = circleRow(tree).props.accessibilityLabel;

    expect(label).toBe('Circle: Inner. Shared into Shared. Tap to change.');
    expect(hasText(tree, 'Shared')).toBe(true);
  });

  it('should still open the picker when the row is tapped', () => {
    mockSharedCircleLinks = [
      { sharedCircleId: 'sc-a', name: 'VCs', isMember: true, localCircleKey: 'circle_vcs' },
    ];

    const tree = render();

    act(() => {
      circleRow(tree).props.onPress();
    });

    expect(tree.root.findByType(CirclePicker).props.visible).toBe(true);
  });
});

// Any node whose direct children include a substring — used to assert what text
// the touchpoint rows render (the "Calendar" tag vs. the raw detail).
const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
  tree.root.findAll(
    (n) => n.children.some((child) => typeof child === 'string' && child.includes(needle)),
  ).length > 0;

describe('PersonDetail touchpoints', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.touchpoints = [];
    mockPerson.hasRealContact = true;
  });

  it('should tag a calendar-sourced met-up as Calendar instead of its raw detail', () => {
    mockPerson.touchpoints = [
      { id: 'tc', kind: 'Met up', detail: 'met up', daysAgo: 2, whenLabel: '2d ago', source: 'calendar' },
    ];

    const tree = render();

    expect(hasText(tree, 'Calendar')).toBe(true);
    expect(hasText(tree, 'met up')).toBe(false);
  });

  it('should render a manually-logged met-up with its own detail and no Calendar tag', () => {
    mockPerson.touchpoints = [
      { id: 'tm', kind: 'Met up', detail: 'coffee downtown', daysAgo: 5, whenLabel: '5d ago', source: 'manual' },
    ];

    const tree = render();

    expect(hasText(tree, 'coffee downtown')).toBe(true);
    expect(hasText(tree, 'Calendar')).toBe(false);
  });

  it('should surface a skip as a dated "Skipped" entry in the recent-touchpoints list', () => {
    mockPerson.touchpoints = [
      { id: 'ts', kind: 'Skipped', detail: 'skipped', daysAgo: 3, whenLabel: '3d ago', source: 'skip' },
    ];

    const tree = render();

    const showsSkipped = hasText(tree, 'Skipped');
    // The relative day now reads as a group HEADER ("3 days ago") rather than a per-row "3d ago".
    const showsWhen = hasText(tree, '3 days ago');
    const showsEmptyState = hasText(tree, 'No touchpoints yet');

    expect(showsSkipped).toBe(true);
    expect(showsWhen).toBe(true);
    expect(showsEmptyState).toBe(false);
  });

  it('should keep rendering non-skip touchpoints exactly as before alongside a skip', () => {
    mockPerson.touchpoints = [
      { id: 'ts', kind: 'Skipped', detail: 'skipped', daysAgo: 1, whenLabel: '1d ago', source: 'skip' },
      { id: 'tm', kind: 'Met up', detail: 'coffee downtown', daysAgo: 5, whenLabel: '5d ago', source: 'manual' },
    ];

    const tree = render();

    expect(hasText(tree, 'Skipped')).toBe(true);
    expect(hasText(tree, 'coffee downtown')).toBe(true);
    expect(hasText(tree, 'Met up')).toBe(true);
  });

  it('should tag a LinkedIn-imported message as LinkedIn and date it in the list', () => {
    mockPerson.touchpoints = [
      {
        id: 'tl',
        kind: 'Messaged',
        detail: '',
        daysAgo: 4780,
        whenLabel: '13y ago',
        source: 'linkedin-import',
        channel: 'linkedin',
      },
    ];

    const tree = render();

    expect(hasText(tree, 'Messaged')).toBe(true);
    expect(hasText(tree, 'LinkedIn')).toBe(true);
    // The compact "13y ago" is expanded into the day header ("13 years ago").
    expect(hasText(tree, '13 years ago')).toBe(true);
    expect(hasText(tree, 'No touchpoints yet')).toBe(false);
  });

  // The importer writes both markers, but they travel through separate sync paths — either one alone
  // must still badge the row rather than leaving it with an empty "· " detail.
  it('should tag a LinkedIn touchpoint that carries only the source marker', () => {
    mockPerson.touchpoints = [
      { id: 'tl', kind: 'Messaged', detail: '', daysAgo: 20, whenLabel: '3w ago', source: 'linkedin-import' },
    ];

    const tree = render();

    expect(hasText(tree, 'LinkedIn')).toBe(true);
  });

  // Old LinkedIn history must not jump the queue: the list is newest-first and capped, so a 2013
  // message sits behind the "show more" toggle rather than displacing recent contact.
  it('should keep a years-old LinkedIn touchpoint below newer ones in the preview', () => {
    mockPerson.touchpoints = [
      { id: 't1', kind: 'Texted', detail: 'quick text', daysAgo: 1, whenLabel: '1d ago', source: 'manual' },
      { id: 't2', kind: 'Texted', detail: 'quick text', daysAgo: 2, whenLabel: '2d ago', source: 'manual' },
      { id: 't3', kind: 'Texted', detail: 'quick text', daysAgo: 3, whenLabel: '3d ago', source: 'manual' },
      { id: 't4', kind: 'Texted', detail: 'quick text', daysAgo: 4, whenLabel: '4d ago', source: 'manual' },
      { id: 't5', kind: 'Texted', detail: 'quick text', daysAgo: 5, whenLabel: '5d ago', source: 'manual' },
      {
        id: 'tl',
        kind: 'Messaged',
        detail: '',
        daysAgo: 4780,
        whenLabel: '13y ago',
        source: 'linkedin-import',
        channel: 'linkedin',
      },
    ];

    const tree = render();

    expect(hasText(tree, 'LinkedIn')).toBe(false);
    // Six distinct days (five recent Texted days + the 2013 LinkedIn day) exceed the 5-day preview,
    // so the oldest day sits behind the toggle, now counted in DAYS.
    expect(hasText(tree, 'Show 1 more day')).toBe(true);
  });

  it('should render a persisted imported last-contact date as a dated "Imported" entry', () => {
    mockPerson.touchpoints = [
      { id: 'ti', kind: 'Imported', detail: 'from your history', daysAgo: 90, whenLabel: '3mo ago', source: 'import' },
    ];

    const tree = render();

    const showsImported = hasText(tree, 'Imported');
    // "3mo ago" is expanded into the day header ("3 months ago").
    const showsWhen = hasText(tree, '3 months ago');
    const showsEmptyState = hasText(tree, 'No touchpoints yet');

    expect(showsImported).toBe(true);
    expect(showsWhen).toBe(true);
    expect(showsEmptyState).toBe(false);
  });

  it('should surface the anchoring contact (not an empty state) when it reads "Last connected" but has no touchpoint row', () => {
    // Invariant: a real anchor set without a touchpoint row (e.g. a
    // Messages/social import folding in a most-recent-message date) must never
    // leave the list reading "No touchpoints yet".
    mockPerson.hasRealContact = true;
    mockPerson.touchpoints = [];

    const tree = render();

    expect(hasText(tree, 'No touchpoints yet')).toBe(false);
  });

  it('should still show the empty "log one above" state for a placeholder (Added) contact with no touchpoints', () => {
    mockPerson.hasRealContact = false;
    mockPerson.touchpoints = [];

    const tree = render();

    expect(hasText(tree, 'No touchpoints yet')).toBe(true);
  });
});

// Grouping by day + collapsing a same-kind run into one deep-linkable row is the fix for the flat
// "Texted · today" wall (see groupTouchpointsByDay + touchpointDeepLink).
describe('PersonDetail touchpoints — day grouping + deep links', () => {
  // The conversation-opening rows carry a link role whose label ends in the "Open …" action phrase.
  const openRow = (
    tree: TestRenderer.ReactTestRenderer,
    needle: string,
  ): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        n.props.accessibilityRole === 'link' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes(needle) &&
        typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.touchpoints = [];
    mockPerson.hasRealContact = true;
    mockPerson.phone = '5551234567';
    mockPerson.email = undefined;
  });

  it('should collapse many same-day, same-kind touchpoints into one counted row under a day header', () => {
    mockPerson.touchpoints = Array.from({ length: 11 }, (_, i) => ({
      id: `t${i}`,
      kind: 'Texted' as const,
      detail: '',
      daysAgo: 0,
      whenLabel: 'today',
      source: 'self-update' as const,
    }));

    const tree = render();

    // One "Today" header, one collapsed "· 11 messages" row — not eleven identical rows.
    expect(hasText(tree, 'Today')).toBe(true);
    expect(hasText(tree, '11 messages')).toBe(true);
    const textedRows = tree.root.findAll(
      (n) => n.children.some((child) => child === 'Texted'),
    );
    expect(textedRows).toHaveLength(1);
  });

  it('should bucket touchpoints across today / yesterday / older under distinct day headers', () => {
    mockPerson.touchpoints = [
      { id: 'a', kind: 'Texted', detail: 'hi', daysAgo: 0, whenLabel: 'today', source: 'manual' },
      { id: 'b', kind: 'Texted', detail: 'yo', daysAgo: 1, whenLabel: 'yesterday', source: 'manual' },
      { id: 'c', kind: 'Texted', detail: 'sup', daysAgo: 2, whenLabel: '2d ago', source: 'manual' },
    ];

    const tree = render();

    expect(hasText(tree, 'Today')).toBe(true);
    expect(hasText(tree, 'Yesterday')).toBe(true);
    expect(hasText(tree, '2 days ago')).toBe(true);
  });

  it('should deep-link a texted group to the mobile Messages conversation on press', () => {
    mockPerson.phone = '5551234567';
    mockPerson.touchpoints = [
      { id: 't1', kind: 'Texted', detail: '', daysAgo: 0, whenLabel: 'today', source: 'self-update' },
      { id: 't2', kind: 'Texted', detail: '', daysAgo: 0, whenLabel: 'today', source: 'self-update' },
    ];

    const tree = render();
    const row = openRow(tree, 'Open conversation in Messages');

    act(() => {
      row!.props.onPress();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
  });

  it('should deep-link an emailed touchpoint to Mail (compose), degrading gracefully', () => {
    mockPerson.phone = undefined;
    mockPerson.email = 'jane@example.com';
    mockPerson.touchpoints = [
      { id: 'te', kind: 'Email', detail: '', daysAgo: 1, whenLabel: 'yesterday', source: 'self-update', channel: 'email' },
    ];

    const tree = render();
    const row = openRow(tree, 'Open in Mail');

    act(() => {
      row!.props.onPress();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('mailto:jane@example.com');
  });

  it('should expose a link role + accessible action phrase on a deep-linkable row (a11y)', () => {
    mockPerson.phone = '5551234567';
    mockPerson.touchpoints = [
      { id: 't1', kind: 'Texted', detail: 'hey', daysAgo: 0, whenLabel: 'today', source: 'manual' },
    ];

    const tree = render();
    const row = openRow(tree, 'Open conversation in Messages');

    expect(row).toBeDefined();
    expect(row!.props.accessibilityRole).toBe('link');
    expect(row!.props.accessibilityLabel).toContain('Texted');
    expect(row!.props.accessibilityLabel).toContain('Today');
  });

  it('should NOT make a neutral Imported anchor row tappable', () => {
    mockPerson.touchpoints = [
      { id: 'ti', kind: 'Imported', detail: 'from your history', daysAgo: 90, whenLabel: '3mo ago', source: 'import' },
    ];

    const tree = render();

    // The Imported row renders, but carries no conversation link to open.
    expect(hasText(tree, 'Imported')).toBe(true);
    expect(openRow(tree, 'Open')).toBeUndefined();
  });
});

// The LinkedIn profile link lives with the other contact handles, NOT in a LinkedIn section of its
// own — the friend's LinkedIn messages are ordinary rows in the touchpoint timeline.
describe('PersonDetail LinkedIn profile row', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPersonValue = mockPerson;
  });

  const linkedinRow = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        n.props.accessibilityLabel === 'Open LinkedIn profile' &&
        typeof n.props.onPress === 'function',
    )[0];

  it('should open the stored profile when the row is pressed', () => {
    mockPersonValue = { ...mockPerson, linkedinUrl: 'linkedin.com/in/jane-doe' };

    const tree = render();
    const row = linkedinRow(tree);
    act(() => row!.props.onPress());

    expect(row).toBeDefined();
    expect(hasText(tree, 'linkedin.com/in/jane-doe')).toBe(true);
    expect(Linking.openURL).toHaveBeenCalledWith('https://www.linkedin.com/in/jane-doe');
  });

  it('should hide the row entirely when no profile URL is known', () => {
    mockPersonValue = { ...mockPerson, linkedinUrl: undefined };

    const tree = render();

    expect(linkedinRow(tree)).toBeUndefined();
  });
});

// The Notes field is a tappable row: collapsed it exposes an "Add note" /
// "Edit note" button, expanded it reveals a "Note" text input.
const noteRow = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      (n.props.accessibilityLabel === 'Add note' || n.props.accessibilityLabel === 'Edit note') &&
      typeof n.props.onPress === 'function',
  )[0];

const noteInputs = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === 'Note');

describe('PersonDetail notes field', () => {
  beforeEach(() => {
    mockSetNote.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.contactNote = undefined;
  });

  it('should keep the notes editor collapsed by default, showing the Add a note placeholder', () => {
    const tree = render();

    const editors = noteInputs(tree);
    const showsPlaceholder = hasText(tree, 'Add a note');

    expect(editors).toHaveLength(0);
    expect(showsPlaceholder).toBe(true);
  });

  it('should reveal the notes input when the Notes row is tapped, mirroring Birthday', () => {
    const tree = render();

    act(() => {
      noteRow(tree).props.onPress();
    });

    const editors = noteInputs(tree);

    expect(editors.length).toBeGreaterThan(0);
  });

  it('should collapse the notes input again when the Notes row is tapped a second time', () => {
    const tree = render();

    act(() => {
      noteRow(tree).props.onPress();
    });
    act(() => {
      noteRow(tree).props.onPress();
    });

    const editors = noteInputs(tree);

    expect(editors).toHaveLength(0);
  });

  it('should persist the typed note via setNote when Save is tapped', () => {
    const tree = render();

    act(() => {
      noteRow(tree).props.onPress();
    });
    act(() => {
      noteInputs(tree)[0].props.onChangeText('Met at the conference');
    });
    const saveButton = tree.root
      .findAll((n) => typeof n.props.onPress === 'function')
      .find((p) => p.findAll((c) => c.children.includes('Save')).length > 0);
    act(() => {
      saveButton!.props.onPress();
    });

    expect(mockSetNote).toHaveBeenCalledWith('p1', 'Met at the conference');
  });

  it('should render a divider above the Notes row (Family follows in the same card)', () => {
    const tree = render();

    const notesStyle = StyleSheet.flatten(noteRow(tree).props.style);
    const birthdayRow = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Add birthday' && typeof n.props.onPress === 'function',
    )[0];
    const birthdayStyle = StyleSheet.flatten(birthdayRow.props.style);
    const addFamily = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Add family member' && typeof n.props.onPress === 'function',
    )[0];
    const addFamilyStyle = StyleSheet.flatten(addFamily.props.style);

    expect(notesStyle.borderTopWidth).toBe(1);
    expect(birthdayStyle.borderTopWidth).toBe(1);
    expect(addFamilyStyle.borderTopWidth).toBe(1);
  });
});

// The header avatar is a button ("View photo" with a photo, "Add photo"
// without). The enlarged viewer is the Modal that contains the "Close photo"
// affordance.
const avatarButton = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];

const photoViewer = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  tree.root
    .findAllByType(Modal)
    .find((m) => m.findAll((n) => n.props.accessibilityLabel === 'Close photo').length > 0);

describe('PersonDetail photo viewer', () => {
  beforeEach(() => {
    mockLaunchImageLibrary.mockReset().mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///picked.jpg' }],
    });
    mockPersistPhoto.mockReset().mockResolvedValue('file:///persisted.png');
    mockSetPersonPhoto.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.photoUri = undefined;
  });

  it('should open the enlarged photo viewer when the avatar is tapped', () => {
    mockPerson.photoUri = 'file:///jane.png';

    const tree = render();
    const before = photoViewer(tree);

    expect(before).toBeUndefined();

    act(() => {
      avatarButton(tree, 'View photo').props.onPress();
    });

    const after = photoViewer(tree);

    expect(after).toBeDefined();
  });

  it('should invoke the existing photo picker + persist flow when Change photo is tapped', async () => {
    mockPerson.photoUri = 'file:///jane.png';

    const tree = render();
    act(() => {
      avatarButton(tree, 'View photo').props.onPress();
    });
    const changeButton = avatarButton(tree, 'Change photo');
    await act(async () => {
      await changeButton.props.onPress();
    });

    expect(mockLaunchImageLibrary).toHaveBeenCalledTimes(1);
    expect(mockPersistPhoto).toHaveBeenCalledWith('file:///picked.jpg', 'p1');
  });

  it('should persist the localized photo to the DB via setPersonPhoto so it survives reload', async () => {
    mockPerson.photoUri = 'file:///jane.png';

    const tree = render();
    act(() => {
      avatarButton(tree, 'View photo').props.onPress();
    });
    const changeButton = avatarButton(tree, 'Change photo');
    await act(async () => {
      await changeButton.props.onPress();
    });

    expect(mockSetPersonPhoto).toHaveBeenCalledWith('p1', 'file:///persisted.png');
  });

  it('should dismiss the enlarged photo viewer when Close is tapped', () => {
    mockPerson.photoUri = 'file:///jane.png';

    const tree = render();
    act(() => {
      avatarButton(tree, 'View photo').props.onPress();
    });

    expect(photoViewer(tree)).toBeDefined();

    act(() => {
      avatarButton(tree, 'Close photo').props.onPress();
    });

    expect(photoViewer(tree)).toBeUndefined();
  });

  it('should offer Add photo (not Change photo) in the viewer when the friend has no photo', () => {
    const tree = render();

    // With no photo the header avatar is the sole "Add photo" button; tapping it
    // opens the viewer, whose own action then also reads "Add photo".
    act(() => {
      avatarButton(tree, 'Add photo').props.onPress();
    });

    const viewer = photoViewer(tree);
    const addAction = viewer!.findAll(
      (n) => n.props.accessibilityLabel === 'Add photo' && typeof n.props.onPress === 'function',
    );
    const changeAction = viewer!.findAll((n) => n.props.accessibilityLabel === 'Change photo');

    expect(viewer).toBeDefined();
    expect(addAction.length).toBeGreaterThan(0);
    expect(changeAction).toHaveLength(0);
  });
});

describe('PersonDetail loading vs not-found', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPersonValue = mockPerson;
    mockPersonLoading = false;
  });

  it('should NOT show "Person not found." while the lookup is still in flight', () => {
    mockPersonValue = undefined;
    mockPersonLoading = true;

    const tree = render();

    expect(hasText(tree, 'Person not found.')).toBe(false);
  });

  it('should show "Person not found." once the lookup resolves to nothing', () => {
    mockPersonValue = undefined;
    mockPersonLoading = false;

    const tree = render();

    expect(hasText(tree, 'Person not found.')).toBe(true);
  });

  it('should not throw a hooks-order error when the SAME screen re-renders from loading to a resolved person', () => {
    // First render: the async lookup is still in flight, so the component takes
    // its early `if (!person)` return. Every hook (incl. the `peopleById`
    // useMemo) must run BEFORE that return, so the hook count is identical to the
    // resolved render — otherwise the transition below throws "Rendered more
    // hooks than during the previous render" (minified React error #310).
    mockPersonValue = undefined;
    mockPersonLoading = true;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <PersonDetail />
        </SafeAreaProvider>,
      );
    });
    const whileLoading = hasText(tree, 'Person not found.');

    // The person resolves; re-render the SAME tree (same component instance) so
    // React compares hook counts across the two renders.
    mockPersonValue = mockPerson;
    mockPersonLoading = false;
    const transition = () =>
      act(() => {
        tree.update(
          <SafeAreaProvider initialMetrics={metrics}>
            <PersonDetail />
          </SafeAreaProvider>,
        );
      });

    expect(transition).not.toThrow();
    const afterResolve = hasText(tree, 'Jane Doe');

    // Loading showed the neutral placeholder (no "not found" flash); the resolved
    // render fills in the person's content — both without a hooks crash.
    expect(whileLoading).toBe(false);
    expect(afterResolve).toBe(true);
  });
});

// Desktop-web presents the person route as a right-hand side panel. The drawer
// must slide in the instant a card is clicked and hydrate async — it must NOT
// stay invisible until the (deferred) person lookup resolves, which read as a
// long open lag. These tests force the web branch and assert the SidePanel is
// mounted both while loading and once resolved (same panel, children swapped).
describe('PersonDetail web side-panel drawer', () => {
  const originalOS = Platform.OS;

  const sidePanels = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((n) => n.props.accessibilityLabel === 'SidePanel:Contact');

  beforeEach(() => {
    // react-native's Jest preset defaults Platform.OS to a native value; flip it
    // to 'web' so PersonDetail takes the SidePanel presentation branch.
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    jest.restoreAllMocks();
    mockPersonValue = mockPerson;
    mockPersonLoading = false;
  });

  it('should mount the side-panel drawer immediately while the person is still loading', () => {
    mockPersonValue = undefined;
    mockPersonLoading = true;

    const tree = render();

    const panels = sidePanels(tree);
    const flashesNotFound = hasText(tree, 'Person not found.');

    // The drawer is open (visible) right away — before any data lands — so the
    // open never waits on the async lookup.
    expect(panels.length).toBeGreaterThan(0);
    expect(flashesNotFound).toBe(false);
  });

  it('should keep the same drawer mounted and fill it once the person resolves', () => {
    mockPersonValue = mockPerson;
    mockPersonLoading = false;

    const tree = render();

    const panels = sidePanels(tree);
    const showsName = hasText(tree, 'Jane Doe');

    expect(panels.length).toBeGreaterThan(0);
    expect(showsName).toBe(true);
  });
});

const actionButton = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAllByType(Button).find((b) => b.props.label === label);

describe('PersonDetail reach-out long-press', () => {
  beforeEach(() => {
    mockReachOut.mockClear();
    mockReachOutCompose.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should open the in-app text composer when the Text action is long-pressed', () => {
    const tree = render();

    const textButton = actionButton(tree, 'Text');
    act(() => {
      textButton!.props.onLongPress();
    });

    expect(mockReachOutCompose).toHaveBeenCalledWith('text');
    expect(mockReachOut).not.toHaveBeenCalled();
  });

  it('should open the in-app email composer when the Email action is long-pressed', () => {
    const tree = render();

    const emailButton = actionButton(tree, 'Email');
    act(() => {
      emailButton!.props.onLongPress();
    });

    expect(mockReachOutCompose).toHaveBeenCalledWith('email');
  });

  it('should no longer render a standalone Conversation starter button', () => {
    const tree = render();

    const starter = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Pick a conversation starter for'),
    );

    expect(starter).toHaveLength(0);
  });
});

describe('PersonDetail rhythm/stats block removal', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockPerson.hasRealContact = true;
  });

  it('should no longer render the rhythm label, status pill, or the text/call/in-person counters', () => {
    mockPerson.hasRealContact = true;

    const tree = render();

    // The whole rhythm/stats cluster is gone: the "{cadence} rhythm" label, the "In rhythm"
    // status pill, and the three-up counters row.
    expect(hasText(tree, 'rhythm')).toBe(false);
    expect(hasText(tree, 'In rhythm')).toBe(false);
    expect(hasText(tree, 'texts')).toBe(false);
    expect(hasText(tree, 'calls')).toBe(false);
    expect(hasText(tree, 'in person')).toBe(false);
  });
});

describe('PersonDetail pending info-request status line', () => {
  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockInfoRequests = [];
  });

  it('should NOT show a "Waiting on…" indicator when the contact has no info request', () => {
    mockInfoRequests = [];

    const tree = render();

    expect(hasText(tree, 'Waiting on')).toBe(false);
  });

  it('should NOT show a "Waiting on…" indicator when the contact merely lacks the field', () => {
    // An empty mailing address alone must never gate the indicator — only a real
    // outstanding request does.
    mockPerson.mailingAddress = undefined;
    mockInfoRequests = [];

    const tree = render();

    expect(hasText(tree, 'Waiting on')).toBe(false);
  });

  it('should show "Waiting on mailing address — request sent" when a request is outstanding', () => {
    mockInfoRequests = [makeInfoRequest({ status: 'pending', sent: true, fields: ['mailing_address'] })];

    const tree = render();

    expect(hasText(tree, 'Waiting on mailing address — request sent')).toBe(true);
  });

  it('should NOT show a "Waiting on…" indicator for a preview-minted request that was never sent', () => {
    // The link was previewed (token minted, link live, poll watching) but the
    // user never tapped Send — so the pending badge must stay hidden.
    mockInfoRequests = [makeInfoRequest({ status: 'pending', sent: false, fields: ['mailing_address'] })];

    const tree = render();

    expect(hasText(tree, 'Waiting on')).toBe(false);
  });

  it('should clear the "Waiting on…" indicator once the request has been answered (received)', () => {
    mockInfoRequests = [makeInfoRequest({ status: 'received', fields: ['mailing_address'] })];

    const tree = render();

    expect(hasText(tree, 'Waiting on')).toBe(false);
  });
});

describe('PersonDetail remove + undo', () => {
  const removeButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) =>
        n.props.accessibilityLabel === 'Remove Jane Doe from Dunbar' &&
        typeof n.props.onPress === 'function',
    )[0];

  // The card mounts several ConfirmDialogs (remove-from-Dunbar, stop-sharing); pick the
  // remove-from-Dunbar one by its title.
  const confirmDialog = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.type === ConfirmDialog && n.props.title === 'Remove Jane Doe?',
    )[0];

  beforeEach(() => {
    mockHideContactWithUndo.mockClear();
    mockUndoHide.mockClear();
    mockShowUndoToast.mockClear();
    mockRouterBack.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should describe the removal as recoverable rather than permanent', () => {
    const tree = render();

    act(() => {
      removeButton(tree).props.onPress();
    });

    const { title, message, confirmLabel } = confirmDialog(tree).props;

    // The old copy claimed "This can't be undone", which was false — the delete
    // is a soft delete and every row survives it.
    expect(message).not.toMatch(/can't be undone/i);
    expect(message).toMatch(/nothing is deleted/i);
    expect(message).toMatch(/restore them/i);
    expect(title).toBe('Remove Jane Doe?');
    expect(confirmLabel).toBe('Remove');
  });

  it('should commit the hide through the undo-capturing path and navigate back', async () => {
    const tree = render();

    act(() => {
      removeButton(tree).props.onPress();
    });
    await act(async () => {
      confirmDialog(tree).props.onConfirm();
    });

    const hideCalls = mockHideContactWithUndo.mock.calls;

    expect(hideCalls).toEqual([['p1']]);
    expect(mockRouterBack).toHaveBeenCalledTimes(1);
  });

  it('should offer the undo through the root-mounted toast, since the screen navigates away', async () => {
    const tree = render();

    act(() => {
      removeButton(tree).props.onPress();
    });
    await act(async () => {
      confirmDialog(tree).props.onConfirm();
    });

    const [message] = mockShowUndoToast.mock.calls[0];

    expect(message).toBe('Removed Jane Doe');
  });

  it('should reverse the exact captured hide when the toast undo runs', async () => {
    const tree = render();

    act(() => {
      removeButton(tree).props.onPress();
    });
    await act(async () => {
      confirmDialog(tree).props.onConfirm();
    });
    const [, undo] = mockShowUndoToast.mock.calls[0];
    act(() => {
      undo();
    });

    const undoCalls = mockUndoHide.mock.calls;

    expect(undoCalls).toEqual([[mockHideUndo]]);
  });
});

describe('PersonDetail family section', () => {
  const familyRemove = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  // Any element carrying `accessibilityLabel` (the pressables in the pickers set both a label and a
  // press handler; some assertions just need presence, so allow either).
  const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
    tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

  const pressLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    mockDeleteRelationship.mockClear();
    mockAddRelationship.mockClear();
    mockLinkRelationship.mockClear();
    mockUpdateRelationshipType.mockClear();
    mockSetRelationshipBirthday.mockClear();
    mockRouterPush.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    // Relationships/people are shared module state; reset so other suites see the default (none).
    mockRelationships = [];
    mockPeople = [];
    jest.restoreAllMocks();
  });

  it('should render Add family member in the contact card without a Family section header', () => {
    mockRelationships = [];

    const tree = render();

    const familyHeadings = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Family',
    );
    const addButton = pressLabel(tree, 'Add family member');

    expect(familyHeadings).toHaveLength(0);
    expect(addButton).toBeDefined();
  });

  it('should surface a labelled Remove affordance for each relationship', () => {
    mockRelationships = [
      makeRelationship({ id: 'r1', name: 'Jamie', relationship: 'wife' }),
      makeRelationship({ id: 'r2', name: 'Alex', relationship: 'son' }),
    ];

    const tree = render();

    const removeJamie = familyRemove(tree, 'Remove Jamie (wife)');
    const removeAlex = familyRemove(tree, 'Remove Alex (son)');

    expect(removeJamie).toBeDefined();
    expect(removeAlex).toBeDefined();
  });

  it('should delete the exact relationship row when its Remove button is pressed', () => {
    mockRelationships = [makeRelationship({ id: 'rel_x', name: 'Jamie', relationship: 'wife' })];

    const tree = render();

    act(() => {
      familyRemove(tree, 'Remove Jamie (wife)').props.onPress();
    });

    const deleteCalls = mockDeleteRelationship.mock.calls;

    expect(deleteCalls).toEqual([['rel_x']]);
  });

  it('should link an existing person as a family member (add flow, person + label)', () => {
    mockPeople = [{ ...mockPerson, id: 'p2', name: 'Jamie Kin' }];

    const tree = render();
    // Open the add-member picker, choose the person, then the relationship label.
    act(() => {
      pressLabel(tree, 'Add family member')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Link Jamie Kin')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Parent')!.props.onPress();
    });

    expect(mockLinkRelationship.mock.calls).toEqual([['p1', 'p2', 'Parent']]);
    expect(mockAddRelationship).not.toHaveBeenCalled();
  });

  it('should add a free-text family member (add flow, typed name + label)', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add family member')!.props.onPress();
    });
    // Type a name that matches nobody, then use it as a free-text name.
    act(() => {
      byLabel(tree, 'Search people or type a name')!.props.onChangeText('Aunt Val');
    });
    act(() => {
      pressLabel(tree, 'Add "Aunt Val" as a new name')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Sibling')!.props.onPress();
    });
    // Free-text adds now offer an optional in-flow birthday; skip it here.
    act(() => {
      pressLabel(tree, 'Skip birthday')!.props.onPress();
    });

    expect(mockAddRelationship.mock.calls).toEqual([
      ['p1', { name: 'Aunt Val', relationship: 'Sibling', birthday: undefined, source: 'manual' }],
    ]);
    expect(mockLinkRelationship).not.toHaveBeenCalled();
  });

  it('should change a relationship label via the dropdown (updating the reverse for linked rows)', () => {
    mockRelationships = [
      makeRelationship({ id: 'rel_link', name: 'Jamie', relationship: 'Parent', relatedPersonId: 'p2' }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Change relationship for Jamie')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Child')!.props.onPress();
    });

    expect(mockUpdateRelationshipType.mock.calls).toEqual([['rel_link', 'Child']]);
  });

  it('should set a family member\u2019s birthday via the row birthday dialog', () => {
    mockRelationships = [makeRelationship({ id: 'rel_b', name: 'Sam', relationship: 'Sibling' })];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Add birthday for Sam')!.props.onPress();
    });
    // The dialog's submit trims + parses; drive its TextInput then submit.
    const dialogInput = tree.root.findAll(
      (n) => (n.type as string) === 'TextInput' && typeof n.props.onChangeText === 'function',
    );
    act(() => {
      dialogInput[dialogInput.length - 1].props.onChangeText('3/14/1990');
    });
    act(() => {
      dialogInput[dialogInput.length - 1].props.onSubmitEditing?.();
    });

    expect(mockSetRelationshipBirthday.mock.calls).toEqual([['rel_b', { month: 3, day: 14, year: 1990 }]]);
  });

  it('should navigate to a linked family member\u2019s card when their name is tapped', () => {
    mockRelationships = [
      makeRelationship({ id: 'rel_link', name: 'Jamie', relationship: 'Parent', relatedPersonId: 'p2' }),
    ];
    mockPeople = [{ ...mockPerson, id: 'p2', name: 'Jamie Kin' }];

    const tree = render();
    act(() => {
      pressLabel(tree, "Open Jamie Kin's card")!.props.onPress();
    });

    expect(mockRouterPush.mock.calls).toEqual([['/person/p2']]);
  });

  it('should stay on the transparent overlay route when a linked member is tapped inside an overlay', () => {
    // Desktop regression: presented as `/person-overlay/<id>`, tapping a linked family member must push
    // the OVERLAY route (not the opaque `/person/<id>`), or the desktop shell lowers the drawer and
    // "nothing happens". See personDetailHref + dunbar-desktop's fronting watcher.
    mockPathname = '/person-overlay/p1';
    mockRelationships = [
      makeRelationship({ id: 'rel_link', name: 'Jamie', relationship: 'Parent', relatedPersonId: 'p2' }),
    ];
    mockPeople = [{ ...mockPerson, id: 'p2', name: 'Jamie Kin' }];

    try {
      const tree = render();
      act(() => {
        pressLabel(tree, "Open Jamie Kin's card")!.props.onPress();
      });

      expect(mockRouterPush.mock.calls).toEqual([['/person-overlay/p2']]);
    } finally {
      mockPathname = '/person/p1';
    }
  });
});

// Desktop regression: the family picker renders inside the web Popover, and the
// FREE-TEXT create path (unlike linking a pre-listed person) requires typing a
// brand-new name into the picker's search field. These tests force the web
// branch and drive the full "type a name → Add "…" → pick a label" flow,
// asserting the repository write — the outcome the user reported as broken.
describe('PersonDetail family add — web free-text create', () => {
  const originalOS = Platform.OS;

  const pressLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === 'Search people or type a name')[0];

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    mockAddRelationship.mockClear();
    mockLinkRelationship.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    mockRelationships = [];
    mockPeople = [];
    jest.restoreAllMocks();
  });

  it('should create a new free-text family member on the web/desktop path', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add family member')!.props.onPress();
    });
    act(() => {
      searchInput(tree).props.onChangeText('Little Kiddo');
    });
    act(() => {
      pressLabel(tree, 'Add "Little Kiddo" as a new name')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Child')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Skip birthday')!.props.onPress();
    });

    const addCalls = mockAddRelationship.mock.calls;

    expect(addCalls).toEqual([
      ['p1', { name: 'Little Kiddo', relationship: 'Child', birthday: undefined, source: 'manual' }],
    ]);
    expect(mockLinkRelationship).not.toHaveBeenCalled();
  });

  it('should add a free-text member WITH an in-flow birthday in one pass ("kid + birthday")', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add family member')!.props.onPress();
    });
    act(() => {
      searchInput(tree).props.onChangeText('Little Kiddo');
    });
    act(() => {
      pressLabel(tree, 'Add "Little Kiddo" as a new name')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Child')!.props.onPress();
    });
    const birthdayField = tree.root.findAll((n) => n.props.accessibilityLabel === 'Birthday (optional)')[0];
    act(() => {
      birthdayField.props.onChangeText('7/4/2016');
    });
    act(() => {
      pressLabel(tree, 'Save family member')!.props.onPress();
    });

    const addCalls = mockAddRelationship.mock.calls;

    expect(addCalls).toEqual([
      [
        'p1',
        {
          name: 'Little Kiddo',
          relationship: 'Child',
          birthday: { month: 7, day: 4, year: 2016 },
          source: 'manual',
        },
      ],
    ]);
    expect(mockLinkRelationship).not.toHaveBeenCalled();
  });

  it('should still link an existing person on the web/desktop path (reverse row preserved)', () => {
    mockPeople = [{ ...mockPerson, id: 'p2', name: 'Jamie Kin' }];

    const tree = render();

    act(() => {
      pressLabel(tree, 'Add family member')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Link Jamie Kin')!.props.onPress();
    });
    act(() => {
      pressLabel(tree, 'Parent')!.props.onPress();
    });

    expect(mockLinkRelationship.mock.calls).toEqual([['p1', 'p2', 'Parent']]);
    expect(mockAddRelationship).not.toHaveBeenCalled();
  });
});

describe('PersonDetail recent-touchpoints limit', () => {
  // A touchpoint whose `detail` is a unique needle, so a row's presence is easy to assert by text.
  const makeTouchpoint = (i: number) => ({
    id: `tp-${i}`,
    kind: 'Texted' as const,
    detail: `detail-${i}`,
    daysAgo: i,
    whenLabel: `${i}d ago`,
    source: 'manual' as const,
  });

  // The single show-more / show-fewer toggle (a button whose label starts with "Show ").
  const moreToggle = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Show ') &&
        typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    // touchpoints ride on the shared person value; reset so other suites see the default (none).
    mockPersonValue = mockPerson;
    jest.restoreAllMocks();
  });

  it('should show only the 5 most recent touchpoints, with a "show more" toggle, when more exist', () => {
    mockPersonValue = { ...mockPerson, touchpoints: Array.from({ length: 7 }, (_, i) => makeTouchpoint(i)) };

    const tree = render();

    const toggle = moreToggle(tree);
    // Each fixture lands on its own day, so the first five DAYS render; the sixth and seventh are
    // withheld behind the toggle (now counted in days).
    expect(hasText(tree, 'detail-4')).toBe(true);
    expect(hasText(tree, 'detail-5')).toBe(false);
    expect(hasText(tree, 'detail-6')).toBe(false);
    expect(toggle?.props.accessibilityLabel).toBe('Show 2 more days');
    expect(toggle?.props.accessibilityState).toEqual({ expanded: false });
  });

  it('should reveal the remaining touchpoints when the toggle is pressed, and flip the control', () => {
    mockPersonValue = { ...mockPerson, touchpoints: Array.from({ length: 7 }, (_, i) => makeTouchpoint(i)) };

    const tree = render();

    act(() => {
      moreToggle(tree)!.props.onPress();
    });

    const toggle = moreToggle(tree);
    // Every touchpoint is now visible and the control offers collapsing back.
    expect(hasText(tree, 'detail-5')).toBe(true);
    expect(hasText(tree, 'detail-6')).toBe(true);
    expect(toggle?.props.accessibilityLabel).toBe('Show fewer');
    expect(toggle?.props.accessibilityState).toEqual({ expanded: true });
  });

  it('should NOT render the toggle when there are 5 or fewer touchpoints', () => {
    mockPersonValue = { ...mockPerson, touchpoints: Array.from({ length: 5 }, (_, i) => makeTouchpoint(i)) };

    const tree = render();

    const toggle = moreToggle(tree);
    // All five show and there is no truncation control at all.
    expect(hasText(tree, 'detail-4')).toBe(true);
    expect(toggle).toBeUndefined();
  });
});

describe('PersonDetail tags', () => {
  // The tag composer input (unique accessibility label on the screen).
  const tagInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === 'Add a tag')[0];

  const pressLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    mockAddTags.mockClear();
    mockRemoveTag.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    mockTags = [];
    jest.restoreAllMocks();
  });

  it('should render each tag as a removable chip', () => {
    mockTags = [
      { tag: 'Product Manager', source: 'linkedin' },
      { tag: 'Rock climbing', source: null },
    ];

    const tree = render();

    // Both tags render as chip text, each with its own remove affordance.
    expect(hasText(tree, 'Product Manager')).toBe(true);
    expect(hasText(tree, 'Rock climbing')).toBe(true);
    expect(pressLabel(tree, 'Remove tag Product Manager')).toBeDefined();
    expect(pressLabel(tree, 'Remove tag Rock climbing')).toBeDefined();
  });

  // Tags moved into the contact card as compact chips; the old fuller treatment's
  // description/help text is intentionally gone. The add affordance still shows
  // (now gated behind the "＋ Tags" link, so it's revealed on tap).
  it('should not render the tags description/help text', () => {
    mockTags = [];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });

    const showsOldPrompt = hasText(tree, 'Add tags like skills, interests, or job titles.');
    const input = tagInput(tree);

    expect(showsOldPrompt).toBe(false);
    expect(input).toBeDefined();
  });

  it('should keep the Tags input hidden until the "＋ Tags" link is tapped, then reveal it', () => {
    mockTags = [];

    const tree = render();
    const before = tagInput(tree);

    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });

    const after = tagInput(tree);

    expect(before).toBeUndefined();
    expect(after).toBeDefined();
  });

  it('should keep existing tag chips visible while the add input stays collapsed', () => {
    mockTags = [{ tag: 'Investor', source: null }];

    const tree = render();

    const input = tagInput(tree);
    const showsChip = hasText(tree, 'Investor');
    const addLink = pressLabel(tree, 'Add tag');

    expect(input).toBeUndefined();
    expect(showsChip).toBe(true);
    expect(addLink).toBeDefined();
  });

  it('should collapse the add input back to the "＋ Tags" link after a tag is added', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });
    act(() => {
      tagInput(tree).props.onChangeText('Investor');
    });
    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });

    const input = tagInput(tree);

    expect(input).toBeUndefined();
  });

  it('should render Tags inside the contact card, after the "Add family member" row', () => {
    mockTags = [{ tag: 'Investor', source: null }];

    const tree = render();

    // Ordered depth-first text: the family add row must precede the Tags add link,
    // proving the Tags section sits in the card right after "+ Add a family member".
    // (The standalone "Tags" label was removed, so anchor the ordering on the
    // "＋ Tags" add link, which still marks the start of the Tags section.)
    const strings = tree.root
      .findAll((n) => n.children.some((child) => typeof child === 'string'))
      .flatMap((n) => n.children.filter((child): child is string => typeof child === 'string'));
    const familyIdx = strings.findIndex((s) => s.includes('Family member'));
    const tagsLinkIdx = strings.findIndex((s) => s === '＋ Tags');

    expect(familyIdx).toBeGreaterThanOrEqual(0);
    expect(tagsLinkIdx).toBeGreaterThan(familyIdx);
  });

  it('should add a tag from the input via the Add button (manual, no source)', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });
    act(() => {
      tagInput(tree).props.onChangeText('Investor');
    });
    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });

    expect(mockAddTags.mock.calls).toEqual([['p1', ['Investor']]]);
  });

  it('should add a tag when the input is submitted with the keyboard', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });
    act(() => {
      tagInput(tree).props.onChangeText('Designer');
    });
    act(() => {
      tagInput(tree).props.onSubmitEditing?.();
    });

    expect(mockAddTags.mock.calls).toEqual([['p1', ['Designer']]]);
  });

  it('should ignore a blank/whitespace-only tag', () => {
    const tree = render();

    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });
    act(() => {
      tagInput(tree).props.onChangeText('   ');
    });
    act(() => {
      pressLabel(tree, 'Add tag')!.props.onPress();
    });

    expect(mockAddTags).not.toHaveBeenCalled();
  });

  it('should remove a tag when its chip remove button is pressed', () => {
    mockTags = [{ tag: 'Investor', source: null }];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Remove tag Investor')!.props.onPress();
    });

    expect(mockRemoveTag.mock.calls).toEqual([['p1', 'Investor']]);
  });

  // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so the
  // accessibility contract is asserted structurally — every interactive tag control
  // exposes a button role + a descriptive label, and the composer input is labelled.
  it('should expose accessible labels + roles on every tag control', () => {
    mockTags = [{ tag: 'Product Manager', source: 'linkedin' }];

    const tree = render();
    // Collapsed: the "＋ Tags" expander itself carries a button role + label.
    const expander = pressLabel(tree, 'Add tag');
    const expanderRole = expander?.props.accessibilityRole;
    act(() => {
      expander!.props.onPress();
    });

    const input = tagInput(tree);
    const addBtn = pressLabel(tree, 'Add tag');
    const removeBtn = pressLabel(tree, 'Remove tag Product Manager');

    expect(expanderRole).toBe('button');
    expect(input.props.accessibilityLabel).toBe('Add a tag');
    expect(addBtn?.props.accessibilityRole).toBe('button');
    expect(removeBtn?.props.accessibilityRole).toBe('button');
    expect(removeBtn?.props.accessibilityLabel).toBe('Remove tag Product Manager');
  });
});

// The Family / Tags add-links read as "＋ <Noun>"; the Email add-another affordance
// now lives inline beside the "Email" label as a compact "＋" button (accessible
// as "Add another email"), sharing the same blue accent treatment (→ c.accent).
describe('PersonDetail add-link consistency', () => {
  beforeEach(() => {
    // A primary email must exist for the "add another email" link to render.
    mockPersonValue = { ...mockPerson, email: 'jane@doe.com' };
    mockContactPoints = [];
    mockTags = [];
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    mockPersonValue = mockPerson;
    mockContactPoints = [];
    jest.restoreAllMocks();
  });

  it('should render the Family/Tags add-links as "＋ Family member" and "＋ Tags"', () => {
    const tree = render();

    const showsFamily = hasText(tree, '＋ Family member');
    const showsTags = hasText(tree, '＋ Tags');

    expect(showsFamily).toBe(true);
    expect(showsTags).toBe(true);
  });

  it('should render the email add-another affordance inline as a "＋" button beside the label', () => {
    const tree = render();

    // The standalone "＋ Email" row is gone; the affordance is now a compact "＋"
    // button next to the "Email" label, exposed via its accessibility label.
    const addEmail = tree.root.findAll(
      (n) =>
        n.props.accessibilityLabel === 'Add another email' &&
        typeof n.props.onPress === 'function',
    );

    expect(hasText(tree, '＋ Email')).toBe(false);
    expect(addEmail).toHaveLength(1);
    expect(addEmail[0].props.accessibilityRole).toBe('button');
    expect(hasText(tree, '＋')).toBe(true);
  });

  it('should no longer render the old "＋ Add …" wording for the add-links', () => {
    const tree = render();

    const showsOldEmail = hasText(tree, '＋ Add email');
    const showsOldFamily = hasText(tree, '＋ Add family member');

    expect(showsOldEmail).toBe(false);
    expect(showsOldFamily).toBe(false);
  });
});

describe('PersonDetail · Request updated information (missing-field seeding)', () => {
  const requestButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Request updated information') &&
        typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    mockStartAssistant.mockClear();
    mockPersonValue = mockPerson; // phone present; email / mailing_address / birthday all missing
  });

  it('should render the Assistant sparkle glyph beside the "Request updated information" label', () => {
    const tree = render();

    const button = requestButton(tree);
    const sparkles = button.findAllByType(AssistantSparkle);
    const showsLabel = hasText(tree, 'Request updated information');

    // The AI sparkle (same mark as the desktop Assistant nav) sits inside the CTA, beside its label.
    expect(sparkles).toHaveLength(1);
    expect(showsLabel).toBe(true);
  });

  it('should seed presetFields with exactly the missing fields (phone excluded) + offerTextBack', () => {
    const tree = render();

    act(() => {
      requestButton(tree).props.onPress();
    });

    expect(mockStartAssistant).toHaveBeenCalledTimes(1);
    const arg = mockStartAssistant.mock.calls[0][0];
    expect(arg.personId).toBe('p1');
    expect(arg.offerTextBack).toBe(true);
    expect(arg.seededFromMissing).toBe(true);
    expect(arg.presetFields).toEqual(expect.arrayContaining(['mailing_address', 'birthday', 'email']));
    expect(arg.presetFields).not.toContain('phone'); // we already have the phone
  });

  it('should fall back to no presetFields (composer defaults) when nothing is missing', () => {
    mockPersonValue = {
      ...mockPerson,
      phone: '5551234567',
      email: 'jane@doe.com',
      mailingAddress: '1 Main St, Springfield',
      birthday: { month: 3, day: 3, year: null },
    } as Person;
    const tree = render();

    act(() => {
      requestButton(tree).props.onPress();
    });

    const arg = mockStartAssistant.mock.calls[0][0];
    expect(arg.presetFields).toBeUndefined();
    expect(arg.seededFromMissing).toBe(false);
  });
});

// Automatic Contacts write-back: after saving a write-back field, the edit handlers fire the silent
// per-person auto-sync (autoSyncContactsWriteback) so the matching Mac Contacts card updates with no
// button click. These assert the handler invokes the bridge wrapper with the person id (the wrapper
// itself gates on desktop + enabled + authorized — covered by its own suite).
describe('PersonDetail · automatic contacts write-back trigger', () => {
  const editNameButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Edit name' && typeof n.props.onPress === 'function',
    )[0];

  const inputByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

  const rowByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    mockAutoSyncContactsWriteback.mockClear();
    // A prior suite can leave `mockPersonValue` pointing at a spread with a mailing address/birthday
    // set; reset to the default person so the "Add …" rows render as expected.
    mockPersonValue = mockPerson;
    mockPerson.phone = '5551234567';
    mockPerson.email = undefined;
    mockPerson.mailingAddress = undefined;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    // Silence the desktop-only gate log the prompt trigger emits under this suite.
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    mockPersonValue = mockPerson;
    mockPerson.phone = '5551234567';
    mockPerson.email = undefined;
    mockPerson.mailingAddress = undefined;
    jest.restoreAllMocks();
  });

  it('should fire the per-person auto-sync after a name save', () => {
    const tree = render();

    act(() => {
      editNameButton(tree).props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onSubmitEditing();
    });

    expect(mockAutoSyncContactsWriteback).toHaveBeenCalledWith('p1');
  });

  it('should fire the per-person auto-sync after a phone save', () => {
    const tree = render();

    act(() => {
      rowByLabel(tree, 'Edit phone').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Phone').props.onSubmitEditing();
    });

    expect(mockAutoSyncContactsWriteback).toHaveBeenCalledWith('p1');
  });

  it('should fire the per-person auto-sync after a mailing-address save', () => {
    const tree = render();

    act(() => {
      rowByLabel(tree, 'Add mailing address').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Mailing address').props.onSubmitEditing();
    });

    expect(mockAutoSyncContactsWriteback).toHaveBeenCalledWith('p1');
  });

  it('should fire the auto-sync only ONCE when a single save triggers both onSubmit and onBlur', () => {
    const tree = render();

    act(() => {
      rowByLabel(tree, 'Edit phone').props.onPress();
    });
    // A single save fires BOTH handlers (blurOnSubmit): onSubmitEditing then onBlur, same value.
    const phoneInput = inputByLabel(tree, 'Phone');
    act(() => {
      phoneInput.props.onSubmitEditing();
      phoneInput.props.onBlur();
    });

    expect(mockAutoSyncContactsWriteback).toHaveBeenCalledTimes(1);
    expect(mockAutoSyncContactsWriteback).toHaveBeenCalledWith('p1');
  });

  it('should NOT fire the auto-sync for a birthday edit (not a write-back field)', () => {
    const tree = render();

    act(() => {
      rowByLabel(tree, 'Add birthday').props.onPress();
    });

    expect(mockAutoSyncContactsWriteback).not.toHaveBeenCalled();
  });
});

// Each manual edit of a write-back field on DESKTOP offers to keep the matching Mac Contacts card
// updated. These tests drive a name save (which calls maybePromptContactsWriteback) with the desktop
// shell + bridge mocked, and cover the behavior fix: the prompt re-shows on EVERY edit while
// write-back is off and the flag is unset; Enable does NOT persist the seen flag; only "Don't ask
// again" does.
describe('PersonDetail · contacts write-back opt-in trigger', () => {
  const editNameButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Edit name' && typeof n.props.onPress === 'function',
    )[0];

  const nameInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === 'Name')[0];

  const writebackPrompt = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findByType(ContactsWritebackPrompt);

  // Tap "Edit name", submit the field, and flush the async gate probe (Promise.all → setState).
  const saveNameEdit = async (tree: TestRenderer.ReactTestRenderer): Promise<void> => {
    act(() => {
      editNameButton(tree).props.onPress();
    });
    await act(async () => {
      nameInput(tree).props.onSubmitEditing();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  };

  beforeEach(() => {
    mockIsDesktopShell = true;
    mockWritebackEnabled = false;
    mockGetSetting.mockClear().mockResolvedValue(undefined);
    mockSetSetting.mockClear();
    mockEnableContactsWriteback.mockClear();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    // The trigger emits a single diagnostic gate log on desktop; keep the suite output quiet.
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    mockIsDesktopShell = false;
    mockWritebackEnabled = false;
    jest.restoreAllMocks();
  });

  it('should open the opt-in modal on the first desktop edit (not seen, write-back off)', async () => {
    const tree = render();
    const before = writebackPrompt(tree).props.visible;

    await saveNameEdit(tree);

    const after = writebackPrompt(tree).props.visible;

    expect(before).toBe(false);
    expect(after).toBe(true);
  });

  it('should NOT open the modal while write-back is already enabled', async () => {
    mockWritebackEnabled = true;

    const tree = render();
    await saveNameEdit(tree);

    const visible = writebackPrompt(tree).props.visible;

    expect(visible).toBe(false);
  });

  it('should stay permanently suppressed after "Don\u2019t ask again" (seen while write-back off)', async () => {
    mockGetSetting.mockResolvedValue('1');
    mockWritebackEnabled = false;

    const tree = render();
    await saveNameEdit(tree);

    const visible = writebackPrompt(tree).props.visible;

    // A genuine "Don't ask again" is seen + disabled — never re-armed, and never cleared.
    expect(visible).toBe(false);
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should re-show on a SUBSEQUENT edit after "Not now" (flag unset, write-back still off)', async () => {
    const tree = render();

    // First edit: prompt shows; "Not now" dismisses this instance only (no flag write).
    await saveNameEdit(tree);
    act(() => {
      writebackPrompt(tree).props.onNotNow();
    });

    const afterNotNow = writebackPrompt(tree).props.visible;

    // Second edit: same (not seen, not enabled) inputs, so it re-arms and shows again.
    await saveNameEdit(tree);

    const afterSecondEdit = writebackPrompt(tree).props.visible;

    expect(afterNotNow).toBe(false);
    expect(afterSecondEdit).toBe(true);
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should enable write-back WITHOUT persisting the seen flag when Enable is tapped', async () => {
    const tree = render();
    await saveNameEdit(tree);

    act(() => {
      writebackPrompt(tree).props.onEnable();
    });

    const visible = writebackPrompt(tree).props.visible;

    expect(mockEnableContactsWriteback).toHaveBeenCalledTimes(1);
    expect(mockSetSetting).not.toHaveBeenCalledWith(CONTACTS_WRITEBACK_PROMPT_SEEN_KEY, '1');
    expect(visible).toBe(false);
  });

  it('should persist the seen flag ONLY when "Don\u2019t ask again" is chosen', async () => {
    const tree = render();
    await saveNameEdit(tree);

    act(() => {
      writebackPrompt(tree).props.onDontAskAgain();
    });

    const visible = writebackPrompt(tree).props.visible;

    expect(mockSetSetting).toHaveBeenCalledWith(CONTACTS_WRITEBACK_PROMPT_SEEN_KEY, '1');
    expect(mockEnableContactsWriteback).not.toHaveBeenCalled();
    expect(visible).toBe(false);
  });
});

// The email row becomes a primary-email dropdown ONLY when the friend owns more
// than one address (primary on the person row + extras from contact_points).
describe('PersonDetail primary-email dropdown', () => {
  const emailRow = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Primary email,') &&
        typeof n.props.onPress === 'function',
    )[0];

  beforeEach(() => {
    mockSetPrimaryEmail.mockClear();
    mockContactPoints = [];
    mockPersonValue = mockPerson;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockContactPoints = [];
    mockPersonValue = mockPerson;
  });

  it('should render a plain (non-dropdown) email row for a single email', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
    ];

    const tree = render();

    const dropdown = emailRow(tree);
    const picker = tree.root.findByType(PrimaryEmailPicker);

    expect(dropdown).toBeUndefined();
    expect(picker.props.visible).toBe(false);
  });

  it('should render a dropdown trigger when the friend has multiple emails', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();

    const dropdown = emailRow(tree);
    const picker = tree.root.findByType(PrimaryEmailPicker);

    expect(dropdown).toBeDefined();
    expect(picker.props.emails).toEqual(['ryanh@loi.vc', 'ryan@personal.com']);
    expect(picker.props.current).toBe('ryanh@loi.vc');
  });

  it('should open the picker when the email dropdown is tapped', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();
    act(() => {
      emailRow(tree)!.props.onPress();
    });

    const picker = tree.root.findByType(PrimaryEmailPicker);

    expect(picker.props.visible).toBe(true);
  });

  it('should persist the chosen email as primary and close the picker', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();
    act(() => {
      emailRow(tree)!.props.onPress();
    });
    act(() => {
      tree.root.findByType(PrimaryEmailPicker).props.onSelect('ryan@personal.com');
    });

    const picker = tree.root.findByType(PrimaryEmailPicker);

    expect(mockSetPrimaryEmail).toHaveBeenCalledWith('p1', 'ryan@personal.com');
    expect(picker.props.visible).toBe(false);
  });

  it('should be a no-op when the already-primary email is picked', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();
    act(() => {
      emailRow(tree)!.props.onPress();
    });
    act(() => {
      tree.root.findByType(PrimaryEmailPicker).props.onSelect('ryanh@loi.vc');
    });

    expect(mockSetPrimaryEmail).not.toHaveBeenCalled();
  });
});

// Optimistic inline-edit display: on save the closed row must show the NEW value immediately —
// the store's `person.<field>` still returns the OLD value until the DB write + `bumpVersion`
// round-trips, which previously flashed the old value for a frame. These drive a save while the
// store still returns the old value (asserting the new value shows with no revert), then push the
// authoritative store update (asserting the value stays put — the override drops cleanly, no
// duplicate/stale render). Mirrors the circle optimistic pattern.
describe('PersonDetail optimistic inline-edit display', () => {
  // Join every string rendered inside a subtree (label + value live in the same row/pressable).
  const textIn = (node: ReactTestInstance): string =>
    node
      .findAll((n) => n.children.some((child) => typeof child === 'string'))
      .flatMap((n) => n.children.filter((child): child is string => typeof child === 'string'))
      .join(' ');

  const pressableByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  const inputByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

  // Re-render the SAME tree with a fresh authoritative person, so React reconciles the store
  // catching up (which must drop the override without a flicker).
  const pushStore = (tree: TestRenderer.ReactTestRenderer, next: Person): void => {
    mockPersonValue = next;
    act(() => {
      tree.update(
        <SafeAreaProvider initialMetrics={metrics}>
          <PersonDetail />
        </SafeAreaProvider>,
      );
    });
  };

  beforeEach(() => {
    mockContactPoints = [];
    mockPersonValue = mockPerson;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockContactPoints = [];
    mockPersonValue = mockPerson;
  });

  it('should show the new NAME immediately after save while the store still returns the old name', () => {
    mockPersonValue = { ...mockPerson, name: 'Jane Doe' };

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit name').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onChangeText('Janet Smith');
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onSubmitEditing();
    });

    // Store STILL returns the old name (no round-trip yet) but the header already shows the new one.
    const header = textIn(pressableByLabel(tree, 'Edit name'));

    expect(header).toContain('Janet Smith');
    expect(header).not.toContain('Jane Doe');
  });

  it('should keep the new NAME (drop the override cleanly) once the store reflects it', () => {
    mockPersonValue = { ...mockPerson, name: 'Jane Doe' };

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit name').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onChangeText('Janet Smith');
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onSubmitEditing();
    });
    // The DB write lands and the store bumps to the new name.
    pushStore(tree, { ...mockPerson, name: 'Janet Smith' });

    const header = textIn(pressableByLabel(tree, 'Edit name'));

    expect(header).toContain('Janet Smith');
    expect(header).not.toContain('Jane Doe');
  });

  it('should show the new PHONE immediately after save, then hold it when the store catches up', () => {
    mockPersonValue = { ...mockPerson, phone: '5551234567' };
    const oldPretty = formatPhonePretty('5551234567');
    const newPretty = formatPhonePretty('5559998888');

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit phone').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Phone').props.onChangeText('5559998888');
    });
    act(() => {
      inputByLabel(tree, 'Phone').props.onSubmitEditing();
    });

    const optimistic = textIn(pressableByLabel(tree, 'Edit phone'));

    expect(optimistic).toContain(newPretty);
    expect(optimistic).not.toContain(oldPretty);

    pushStore(tree, { ...mockPerson, phone: '5559998888' });

    const settled = textIn(pressableByLabel(tree, 'Edit phone'));

    expect(settled).toContain(newPretty);
    expect(settled).not.toContain(oldPretty);
  });

  it('should show the new EMAIL immediately after save, then hold it when the store catches up', () => {
    mockPersonValue = { ...mockPerson, email: 'jane@doe.com' };

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit email').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Email').props.onChangeText('janet@smith.com');
    });
    act(() => {
      inputByLabel(tree, 'Email').props.onSubmitEditing();
    });

    const optimistic = textIn(pressableByLabel(tree, 'Edit email'));

    expect(optimistic).toContain('janet@smith.com');
    expect(optimistic).not.toContain('jane@doe.com');

    pushStore(tree, { ...mockPerson, email: 'janet@smith.com' });

    const settled = textIn(pressableByLabel(tree, 'Edit email'));

    expect(settled).toContain('janet@smith.com');
    expect(settled).not.toContain('jane@doe.com');
  });

  it('should show the new MAILING ADDRESS immediately after save, then hold it when the store catches up', () => {
    mockPersonValue = { ...mockPerson, mailingAddress: '1 Main St' };

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit mailing address').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Mailing address').props.onChangeText('2 Oak Ave');
    });
    act(() => {
      inputByLabel(tree, 'Mailing address').props.onSubmitEditing();
    });

    const optimistic = textIn(pressableByLabel(tree, 'Edit mailing address'));

    expect(optimistic).toContain('2 Oak Ave');
    expect(optimistic).not.toContain('1 Main St');

    pushStore(tree, { ...mockPerson, mailingAddress: '2 Oak Ave' });

    const settled = textIn(pressableByLabel(tree, 'Edit mailing address'));

    expect(settled).toContain('2 Oak Ave');
    expect(settled).not.toContain('1 Main St');
  });

  it('should re-seed the editor from the pending value when re-opened before the store catches up', () => {
    mockPersonValue = { ...mockPerson, name: 'Jane Doe' };

    const tree = render();
    act(() => {
      pressableByLabel(tree, 'Edit name').props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onChangeText('Janet Smith');
    });
    act(() => {
      inputByLabel(tree, 'Name').props.onSubmitEditing();
    });
    // Re-open before the store round-trips: the draft must seed from the optimistic value, not the
    // stale store name.
    act(() => {
      pressableByLabel(tree, 'Edit name').props.onPress();
    });

    const draft = inputByLabel(tree, 'Name').props.value;

    expect(draft).toBe('Janet Smith');
  });
});

// Multi-email editing: a friend can own several addresses (the primary on the
// person row + extras in contact_points). The primary stays editable and its
// picker chooses which is default; each EXTRA gets its own inline-editable +
// removable row, and an "Add another email" affordance adds more. These assert
// the add/edit/remove wiring (the repository writers have their own SQLite suite)
// and the optimistic row display, plus the accessibility contract.
describe('PersonDetail multi-email editing', () => {
  const pressLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  const inputByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

  beforeEach(() => {
    mockAddEmail.mockClear();
    mockEditEmail.mockClear();
    mockRemoveEmail.mockClear();
    mockContactPoints = [];
    mockPersonValue = mockPerson;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockContactPoints = [];
    mockPersonValue = mockPerson;
  });

  it('should NOT offer "Add another email" until the friend has a primary email', () => {
    mockPersonValue = { ...mockPerson, email: undefined };
    mockContactPoints = [];

    const tree = render();

    // With no email, the primary row is the "Add email" entry point; there is no
    // "add ANOTHER email" affordance yet.
    expect(pressLabel(tree, 'Add another email')).toBeUndefined();
    expect(pressLabel(tree, 'Add email')).toBeDefined();
  });

  it('should add a second email via the "Add another email" inline input', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Add another email')!.props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onChangeText('ryan@personal.com');
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onSubmitEditing();
    });

    expect(mockAddEmail).toHaveBeenCalledWith('p1', 'ryan@personal.com');
  });

  it('should show the newly-added email as an editable row immediately (optimistic, before the store lands)', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Add another email')!.props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onChangeText('ryan@personal.com');
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onSubmitEditing();
    });

    // The store's contact points are unchanged (no round-trip yet) but the new
    // address already renders as its own editable row.
    const row = pressLabel(tree, 'Edit email ryan@personal.com');

    expect(row).toBeDefined();
  });

  it('should ignore a blank submission from the add-email input', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Add another email')!.props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onChangeText('   ');
    });
    act(() => {
      inputByLabel(tree, 'Add another email').props.onSubmitEditing();
    });

    expect(mockAddEmail).not.toHaveBeenCalled();
  });

  it('should edit an EXTRA email in place when the friend already has 2+', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Edit email ryan@personal.com')!.props.onPress();
    });
    act(() => {
      inputByLabel(tree, 'Edit email ryan@personal.com').props.onChangeText('ryan@newmail.com');
    });
    act(() => {
      inputByLabel(tree, 'Edit email ryan@personal.com').props.onSubmitEditing();
    });

    expect(mockEditEmail).toHaveBeenCalledWith('p1', 'ryan@personal.com', 'ryan@newmail.com');
  });

  it('should keep the PRIMARY email inline-editable even when the friend has 2+ emails', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();

    // The primary row exposes BOTH an inline "Edit email" affordance and the
    // "Primary email, …" picker trigger (previously it only opened the picker).
    const editPrimary = pressLabel(tree, 'Edit email');
    const choosePrimary = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Primary email,') &&
        typeof n.props.onPress === 'function',
    )[0];

    expect(editPrimary).toBeDefined();
    expect(choosePrimary).toBeDefined();
  });

  it('should remove an EXTRA email when its remove control is pressed', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();
    act(() => {
      pressLabel(tree, 'Remove email ryan@personal.com')!.props.onPress();
    });

    expect(mockRemoveEmail).toHaveBeenCalledWith('p1', 'ryan@personal.com');
  });

  it('should drop the removed email row immediately (optimistic, before the store lands)', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();

    const before = pressLabel(tree, 'Edit email ryan@personal.com');

    act(() => {
      pressLabel(tree, 'Remove email ryan@personal.com')!.props.onPress();
    });

    const after = pressLabel(tree, 'Edit email ryan@personal.com');

    expect(before).toBeDefined();
    expect(after).toBeUndefined();
  });

  // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so the
  // accessibility contract is asserted structurally — every interactive email
  // control exposes a button role + a descriptive label.
  it('should expose accessible labels + roles on every email control', () => {
    mockPersonValue = { ...mockPerson, email: 'ryanh@loi.vc' };
    mockContactPoints = [
      makeContactPoint({ id: 'e1', kind: 'email', value: 'ryanh@loi.vc', isPrimary: true }),
      makeContactPoint({ id: 'e2', kind: 'email', value: 'ryan@personal.com', isPrimary: false }),
    ];

    const tree = render();

    const editExtra = pressLabel(tree, 'Edit email ryan@personal.com');
    const removeExtra = pressLabel(tree, 'Remove email ryan@personal.com');
    const addAnother = pressLabel(tree, 'Add another email');

    expect(editExtra?.props.accessibilityRole).toBe('button');
    expect(removeExtra?.props.accessibilityRole).toBe('button');
    expect(removeExtra?.props.accessibilityLabel).toBe('Remove email ryan@personal.com');
    expect(addAnother?.props.accessibilityRole).toBe('button');
  });
});

/**
 * A circle pick bumps the store, and every bump re-runs every db hook and re-renders this screen — so
 * anything here that walks the whole contact list is paid on each one. Indexing all of `people` to
 * resolve linked family members did exactly that, rebuilding an 8,300-entry Map to answer the zero
 * lookups a friend with no linked family needs. The index is now narrowed to the ids the rows actually
 * resolve; these pin both halves of that: no scan when nothing is linked, and the live name still wins
 * over the snapshot stored on the relationship row when something is.
 */
describe('PersonDetail linked-family index', () => {
  /**
   * A people list that records how many times a row's id was inspected during render. The accessor is
   * installed with `defineProperty` rather than an object literal on purpose: an object spread carrying
   * a getter is lowered to `Object.assign`, which READS the accessor and stores a plain value — so the
   * counter would tick once per row at construction and measure nothing.
   */
  function countingPeople(rows: Person[]): { people: Person[]; reads: () => number } {
    let reads = 0;
    const people = rows.map((row) => {
      const spy = { ...row } as Person;
      Object.defineProperty(spy, 'id', {
        get() {
          reads += 1;
          return row.id;
        },
      });
      return spy;
    });
    return { people, reads: () => reads };
  }

  it('should not walk the people list when no family member is linked', () => {
    // Arrange: an unlinked (name-only) family row — the common case — and a list big enough that a
    // full pass over it is unmistakable in the read count.
    mockRelationships = [makeRelationship({ id: 'rel_plain', name: 'Sam', relatedPersonId: null })];
    const roster = Array.from({ length: 50 }, (_, i) => ({
      ...mockPerson,
      id: `p${i}`,
      name: `Person ${i}`,
    }));
    const { people, reads } = countingPeople(roster);
    mockPeople = people;

    // Act.
    render();

    // Assert: indexing every contact (what building the whole id→person Map costs) would read each
    // row at least once. A handful of incidental lookups by other rows on the card is fine.
    expect(reads()).toBeLessThan(roster.length);
  });

  it('should still resolve a linked member’s CURRENT name from the people list', () => {
    // Arrange: the relationship row holds a stale snapshot of the name ("Jamie"); the person row has
    // since been renamed, and the card must show the rename.
    mockRelationships = [
      makeRelationship({ id: 'rel_link', name: 'Jamie', relationship: 'Parent', relatedPersonId: 'p2' }),
    ];
    mockPeople = [{ ...mockPerson, id: 'p2', name: 'Jamie Kin' }];

    // Act.
    const tree = render();

    // Assert.
    expect(hasText(tree, 'Jamie Kin')).toBe(true);
  });
});
