/// <reference types="jest" />
import { Alert, Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import MessagePerson from './message-person';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// On desktop web the sheet is presented through the SidePanel, whose NATIVE stub
// renders nothing under Jest (the real implementation is SidePanel.web.tsx). Pass
// the children straight through so the compose UI is inspectable here — this test
// is about the desktop capability gate + send routing, not the panel chrome.
jest.mock('@/components/SidePanel', () => ({
  SidePanel: ({ children }: { children: React.ReactNode }) => children,
}));

// The macOS Messages bridge send is exercised end-to-end in desktop-text.test.ts;
// here we mock it to assert the compose screen ROUTES the send (with the picked
// attachment) through it and handles each result honestly.
const mockSendDesktopMessage = jest.fn();
jest.mock('@/lib/desktop-text', () => ({
  sendDesktopMessage: (...args: unknown[]) => mockSendDesktopMessage(...args),
}));

let mockParams: { id: string; channel?: string } = { id: 'p1' };
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

type Prepared = { uri: string; mimeType: string; filename: string; kind: string; size?: number };
let mockPrepared: Prepared = {
  uri: 'file:///docs/attachment-1.jpg',
  mimeType: 'image/jpeg',
  filename: 'photo.jpg',
  kind: 'image',
};
jest.mock('@/lib/attachment', () => ({
  ...jest.requireActual('@/lib/attachment'),
  prepareMediaAttachment: (input: { uri: string }) => Promise.resolve({ ...mockPrepared, uri: mockPrepared.uri || input.uri }),
}));

let mockLibraryResult: Record<string, any> = { canceled: true };
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: () => Promise.resolve(mockLibraryResult),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: () => Promise.resolve({ canceled: true }),
}));

let mockPerson: Person | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePerson: () => mockPerson,
  useContactPoints: () => [],
  useSetting: () => undefined,
}));

jest.mock('@/components/ConversationStarterPicker', () => ({
  ConversationStarterPicker: () => null,
}));

jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({
    composeEmail: jest.fn(() => Promise.resolve({ outcome: 'sent', client: 'apple' })),
    picker: null,
  }),
}));

// expo-sms is unavailable off-iOS; if the desktop routing were skipped the screen
// would fall through to here, so a call to sendSMSAsync would be a red flag.
const mockSendSMS = jest.fn(() => Promise.resolve({ result: 'sent' as const }));
jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(false)),
  sendSMSAsync: (...args: unknown[]) => mockSendSMS(...(args as [])),
}));

const mockAddTouchpoint = jest.fn();
jest.mock('@/data/repository', () => ({
  addTouchpoint: (id: string, channel: string) => mockAddTouchpoint(id, channel),
  setPreferredTextChannel: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: () => Promise.resolve('ref123'),
}));

const person: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: 'jane@example.com',
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <MessagePerson />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

const messageInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.multiline === true);

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

type BridgeGlobal = { __dunbarMessagesSend?: unknown; __dunbarMessagesCanAttach?: unknown };
const w = window as unknown as BridgeGlobal;

/** Pick a library photo through the "Add photo or video" control and settle the copy. */
const attachPhoto = async (tree: TestRenderer.ReactTestRenderer) => {
  mockLibraryResult = {
    canceled: false,
    assets: [{ uri: 'file:///cache/pic.jpg', mimeType: 'image/jpeg', fileName: 'pic.jpg', type: 'image' }],
  };
  mockPrepared = {
    uri: 'file:///docs/attachment-1.jpg',
    mimeType: 'image/jpeg',
    filename: 'pic.jpg',
    kind: 'image',
  };
  await act(async () => {
    await byLabel(tree, 'Add photo or video')!.props.onPress();
  });
};

const originalOS = Platform.OS;

describe('MessagePerson desktop macOS Messages attachment send', () => {
  beforeEach(() => {
    // Present as desktop web (Expo web inside Electron).
    Platform.OS = 'web';
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockLibraryResult = { canceled: true };
    // The desktop shell reports an attachment-capable Messages bridge.
    w.__dunbarMessagesSend = jest.fn();
    w.__dunbarMessagesCanAttach = true;
    mockSendDesktopMessage.mockReset().mockResolvedValue({ ok: true });
    jest.clearAllMocks();
  });

  afterEach(() => {
    Platform.OS = originalOS;
    delete w.__dunbarMessagesSend;
    delete w.__dunbarMessagesCanAttach;
  });

  it('should OFFER the photo/video attach control on the text channel when the desktop bridge can attach', () => {
    const tree = render();

    expect(byLabel(tree, 'Add photo or video')).toBeDefined();
  });

  it('should HIDE the attach control when the desktop bridge cannot attach (older build / standalone web)', () => {
    // Bridge present but no attach capability marker → honestly not offered.
    delete w.__dunbarMessagesCanAttach;

    const tree = render();

    expect(byLabel(tree, 'Add photo or video')).toBeUndefined();
  });

  it('should describe the desktop delivery path accurately under the attachment', async () => {
    const tree = render();
    await attachPhoto(tree);

    expect(text(tree)).toContain('Sent through macOS Messages');
  });

  it('should route the send through the macOS Messages bridge WITH the picked attachment, then log + dismiss', async () => {
    const tree = render();
    await attachPhoto(tree);

    act(() => {
      messageInput(tree).props.onChangeText('Look at this!');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(mockSendDesktopMessage).toHaveBeenCalledWith('5551234567', 'Look at this!', {
      uri: 'file:///docs/attachment-1.jpg',
      filename: 'pic.jpg',
      mimeType: 'image/jpeg',
    });
    // The iOS expo-sms leg must NOT run on desktop.
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(mockBack).toHaveBeenCalled();
  });

  it('should route a text-only desktop send through the bridge with no attachment', async () => {
    const tree = render();

    act(() => {
      messageInput(tree).props.onChangeText('Just checking in.');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(mockSendDesktopMessage).toHaveBeenCalledWith('5551234567', 'Just checking in.', null);
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should surface an actionable Automation-permission message and NOT claim success when denied', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'denied', needsAutomationPermission: true });

    const tree = render();
    await attachPhoto(tree);

    act(() => {
      messageInput(tree).props.onChangeText('Look at this!');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(alert).toHaveBeenCalledWith(
      'Let Dunbar send through Messages',
      expect.stringContaining('Automation'),
    );
    // Honesty-first: a denied send is never logged as a touchpoint and never dismisses as sent.
    expect(mockAddTouchpoint).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();

    alert.mockRestore();
  });

  it('should surface an honest error (not success) on a generic bridge failure', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'failed' });

    const tree = render();
    act(() => {
      messageInput(tree).props.onChangeText('Hi there.');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(alert).toHaveBeenCalledWith(
      "Couldn't send through Messages",
      expect.any(String),
    );
    expect(mockAddTouchpoint).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();

    alert.mockRestore();
  });
});
