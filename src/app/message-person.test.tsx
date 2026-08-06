/// <reference types="jest" />
import { Alert, Linking, Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { ContactPoint, Person } from '@/data/types';

import MessagePerson from './message-person';

// The theme hook (via the repository) imports the SQLite-backed db at load
// time, which has no native binding under Jest. Stub it to the no-db path so
// the screen can render in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route params (id + channel + shared content) without a router
// root.
let mockParams: { id: string; channel?: string; body?: string; imageUri?: string } = { id: 'p1' };
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

// Only the filesystem copy is stubbed (no native fs under Jest) — the pure
// naming / delivery-note / size helpers stay real so the notes the screen shows
// are the ones the library actually produces.
type Prepared = { uri: string; mimeType: string; filename: string; kind: string; size?: number };
let mockPrepared: Prepared = {
  uri: 'file:///prepared.jpg',
  mimeType: 'image/jpeg',
  filename: 'photo.jpg',
  kind: 'image',
};
const mockPrepare = jest.fn((_input: { uri: string }) => Promise.resolve(mockPrepared));
jest.mock('@/lib/attachment', () => ({
  ...jest.requireActual('@/lib/attachment'),
  prepareMediaAttachment: (input: { uri: string }) => mockPrepare(input),
}));

// Drive the library + document pickers without a native sheet.
let mockLibraryResult: Record<string, any> = { canceled: true };
const mockLaunchLibrary = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockLibraryResult),
);
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (options: Record<string, unknown>) => mockLaunchLibrary(options),
}));

let mockDocumentResult: Record<string, any> = { canceled: true };
const mockGetDocument = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockDocumentResult),
);
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (options: Record<string, unknown>) => mockGetDocument(options),
}));

// `mock`-prefixed names are allowed inside a jest.mock factory; drive the person
// the screen loads (undefined exercises the "not found" fallback) and any extra
// contact points (a secondary email exercises the contact-point fallback).
let mockPerson: Person | undefined;
let mockContactPoints: ContactPoint[] = [];
// The composer seeds its Messages/WhatsApp toggle from the global default
// (Settings ▸ Messaging app) via `useSetting`; default it to unset so the base
// tests keep Messages as the seed, and set it per-test for the default tests.
let mockDefaultTextChannel: string | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePerson: () => mockPerson,
  useContactPoints: () => mockContactPoints,
  useSetting: () => mockDefaultTextChannel,
}));

// Capture the starter picker's props so a test can drive a selection without
// rendering the real, theme-backed sheet.
const mockStarterPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/ConversationStarterPicker', () => ({
  ConversationStarterPicker: (props: Record<string, any>) => {
    mockStarterPicker.props = props;
    return null;
  },
}));

// Email routes through the shared chosen-email-app composer; capture its calls
// and resolve to a launched ('sent') hand-off so the touchpoint logs.
const mockComposeEmail = jest.fn((_params: Record<string, unknown>) =>
  Promise.resolve({ outcome: 'sent' as const, client: 'apple' as const }),
);
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({
    composeEmail: (params: Record<string, unknown>) => mockComposeEmail(params),
    picker: null,
  }),
}));

const mockSendSMS = jest.fn(
  (_recipients: string[], _body: string, _options?: Record<string, unknown>) =>
    Promise.resolve({ result: 'sent' as const }),
);
jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  sendSMSAsync: (recipients: string[], body: string, options?: Record<string, unknown>) =>
    mockSendSMS(recipients, body, options),
}));

const mockAddTouchpoint = jest.fn();
const mockSetPreferredTextChannel = jest.fn((_id: string, _channel: string) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  addTouchpoint: (id: string, channel: string) => mockAddTouchpoint(id, channel),
  setPreferredTextChannel: (id: string, channel: string) =>
    mockSetPreferredTextChannel(id, channel),
}));

// The Invite chip resolves a stable anon id to tag the referral link; pin it so
// the inserted invite text is deterministic.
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

// Provide synchronous safe-area metrics so `Screen` (which reads
// `useSafeAreaInsets`) can render without a live native provider.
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

// The message field is the only multiline TextInput on the sheet (the subject
// field is single-line), so `multiline` uniquely identifies it now that its
// placeholder is the personalized greeting rather than a fixed string.
const messageInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.multiline === true);

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const MB = 1024 * 1024;

/** Pick a library asset through the "Add photo or video" control and settle the copy. */
const attach = async (
  tree: TestRenderer.ReactTestRenderer,
  asset: Record<string, unknown>,
  prepared: Prepared,
) => {
  mockLibraryResult = { canceled: false, assets: [asset] };
  mockPrepared = prepared;
  await act(async () => {
    await byLabel(tree, 'Add photo or video')!.props.onPress();
  });
};

const videoAsset = (bytes: number) => ({
  uri: 'file:///cache/IMG_0002.MOV',
  mimeType: 'video/quicktime',
  fileName: 'IMG_0002.MOV',
  type: 'video',
  fileSize: bytes,
});

const preparedVideo = (bytes: number): Prepared => ({
  uri: 'file:///docs/attachment-1.mov',
  mimeType: 'video/quicktime',
  filename: 'IMG_0002.mov',
  kind: 'video',
  size: bytes,
});

// Reset the global messaging-app default before EVERY test (across all describes)
// so a default-seeding test can't leak its choice into a later text-send test.
beforeEach(() => {
  mockDefaultTextChannel = undefined;
});

describe('MessagePerson', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockContactPoints = [];
    mockStarterPicker.props = null;
    mockLibraryResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = { uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', kind: 'image' };
    jest.clearAllMocks();
  });

  it('should start empty and show the personalized reach-out greeting as a placeholder tip', () => {
    const tree = render();

    const input = messageInput(tree);

    expect(input.props.value).toBe('');
    expect(input.props.placeholder).toBe('Hi Jane, thinking of you…');
  });

  it('should render the recipient name and an Add photo or video control for a text compose', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Jane Doe');
    expect(json).toContain('Add photo or video');
  });

  it('should offer photo/video AND iOS audio attach on the Messages text channel (long-press Text regression)', () => {
    // The long-press "Text" path opens this sheet on the Messages channel (the
    // default toggle). Under jest-expo Platform.OS === 'ios', so MMS attachments
    // are supported and the shared AttachmentField must surface both the
    // photo/video control and the iOS-only audio pick — the affordance the bug
    // report said was missing in Messages.
    const tree = render();

    expect(byLabel(tree, 'Send by Messages')?.props.accessibilityState.selected).toBe(true);
    expect(byLabel(tree, 'Add photo or video')).toBeDefined();
    expect(byLabel(tree, 'Add audio file')).toBeDefined();
  });

  it('should populate the message body with the personalized starter when one is picked', () => {
    const tree = render();

    act(() => {
      mockStarterPicker.props?.onSelect('Long time no talk {firstname}…');
    });

    const input = messageInput(tree);

    expect(input.props.value).toBe('Long time no talk Jane…');
    expect(mockStarterPicker.props?.visible).toBe(false);
  });

  it('should insert the invite blurb as the real message value when the Invite chip is tapped', async () => {
    const tree = render();

    const invite = byLabel(tree, 'Insert an invite to Dunbar');
    await act(async () => {
      await invite!.props.onPress();
    });

    const input = messageInput(tree);

    expect(input.props.value).toContain('https://apps.apple.com/app/id6785679511?ref=ref123');
  });

  it('should text exactly what the user typed via SMS when Preview is tapped', async () => {
    const tree = render();

    act(() => {
      messageInput(tree).props.onChangeText('See you Friday!');
    });

    const send = byLabel(tree, 'Preview message');
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'See you Friday!', undefined);
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(mockBack).toHaveBeenCalled();
  });

  it('should default the text channel to Messages and offer a WhatsApp toggle', () => {
    const tree = render();

    const messages = byLabel(tree, 'Send by Messages');
    const whatsapp = byLabel(tree, 'Send by WhatsApp');

    expect(messages?.props.accessibilityState.selected).toBe(true);
    expect(whatsapp?.props.accessibilityState.selected).toBe(false);
  });

  it("should seed the toggle from the friend's remembered WhatsApp channel", () => {
    mockPerson = { ...person, preferredTextChannel: 'whatsapp' };

    const tree = render();

    const whatsapp = byLabel(tree, 'Send by WhatsApp');

    expect(whatsapp?.props.accessibilityState.selected).toBe(true);
  });

  it('should seed the toggle from the global WhatsApp default when the friend has no choice', () => {
    mockDefaultTextChannel = 'whatsapp';

    const tree = render();

    const whatsapp = byLabel(tree, 'Send by WhatsApp');
    const messages = byLabel(tree, 'Send by Messages');

    expect(whatsapp?.props.accessibilityState.selected).toBe(true);
    expect(messages?.props.accessibilityState.selected).toBe(false);
  });

  it('should let a per-friend channel WIN over the global default in the toggle', () => {
    mockDefaultTextChannel = 'whatsapp';
    mockPerson = { ...person, preferredTextChannel: 'messages' };

    const tree = render();

    const messages = byLabel(tree, 'Send by Messages');

    expect(messages?.props.accessibilityState.selected).toBe(true);
  });

  it('should default the toggle to Messages when the global default is "ask"', () => {
    mockDefaultTextChannel = 'ask';

    const tree = render();

    const messages = byLabel(tree, 'Send by Messages');

    expect(messages?.props.accessibilityState.selected).toBe(true);
  });

  it('should persist the switch and deep-link WhatsApp with the typed body on send', async () => {
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const tree = render();

    act(() => {
      byLabel(tree, 'Send by WhatsApp')!.props.onPress();
    });

    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'whatsapp');

    act(() => {
      messageInput(tree).props.onChangeText('See you Friday!');
    });
    const send = byLabel(tree, 'Preview message');
    await act(async () => {
      send!.props.onPress();
    });
    const url = (Linking.openURL as jest.Mock).mock.calls[0][0];

    expect(url).toContain('whatsapp://send?phone=15551234567');
    expect(url).toContain('text=See%20you%20Friday!');
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(mockBack).toHaveBeenCalled();
  });

  it('should route an email compose through the chosen email app with a subject field', async () => {
    mockParams = { id: 'p1', channel: 'email' };

    const tree = render();

    const subject = tree.root.find((n) => n.props.placeholder === 'Optional email subject');
    act(() => {
      subject.props.onChangeText('Hello');
      messageInput(tree).props.onChangeText('Hope you are well.');
    });

    const send = byLabel(tree, 'Preview email');
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      subject: 'Hello',
      body: 'Hope you are well.',
      attachments: undefined,
    });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should fall back to the email composer for a text compose on a friend with an email but no phone', async () => {
    mockPerson = { ...person, phone: undefined };

    const tree = render();

    // The sheet resolves to email mode (Preview email + a subject field) rather
    // than dead-ending on a phone-less text send.
    const send = byLabel(tree, 'Preview email');
    const subject = tree.root.find((n) => n.props.placeholder === 'Optional email subject');

    expect(send).toBeDefined();
    expect(subject).toBeDefined();

    act(() => {
      messageInput(tree).props.onChangeText('Hope you are well.');
    });
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      subject: undefined,
      body: 'Hope you are well.',
      attachments: undefined,
    });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should fall back to a contact-point email for a text compose when the primary email is empty', async () => {
    mockPerson = { ...person, phone: undefined, email: undefined };
    mockContactPoints = [
      {
        id: 'cp1',
        kind: 'email',
        value: 'secondary@example.com',
        normalizedKey: 'secondary@example.com',
        isPrimary: false,
      },
    ];

    const tree = render();

    const send = byLabel(tree, 'Preview email');

    expect(send).toBeDefined();

    act(() => {
      messageInput(tree).props.onChangeText('Hope you are well.');
    });
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'secondary@example.com',
      subject: undefined,
      body: 'Hope you are well.',
      attachments: undefined,
    });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should show a not-found fallback when the person is missing', () => {
    mockPerson = undefined;

    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Person not found.');
  });

  it('should seed the message body from a shared body param', () => {
    mockParams = { id: 'p1', body: 'Read this: https://example.com' };

    const tree = render();

    const input = messageInput(tree);

    expect(input.props.value).toBe('Read this: https://example.com');
  });

  it('should attach a shared image as the compose attachment (as an image kind)', async () => {
    mockParams = { id: 'p1', imageUri: 'file:///shared.jpg' };

    const tree = render();
    await flush();

    const remove = byLabel(tree, 'Remove attachment');

    expect(mockPrepare).toHaveBeenCalledWith({ uri: 'file:///shared.jpg', kind: 'image' });
    expect(remove).toBeDefined();
  });
});

describe('MessagePerson video attachment', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockContactPoints = [];
    mockLibraryResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = { uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', kind: 'image' };
    jest.clearAllMocks();
  });

  it('should offer photos and videos from the one media control', async () => {
    const tree = render();

    await act(async () => {
      await byLabel(tree, 'Add photo or video')!.props.onPress();
    });

    expect(mockLaunchLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images', 'videos'] }),
    );
  });

  it('should preview a picked video by name and size with an honest delivery note', async () => {
    const tree = render();
    await attach(tree, videoAsset(2 * MB), preparedVideo(2 * MB));

    const preview = byLabel(tree, 'Video attachment');
    const rendered = text(tree);

    expect(preview).toBeDefined();
    expect(rendered).toContain('IMG_0002.MOV');
    expect(rendered).toContain('2.0 MB');
    expect(rendered).toContain('Each text carries the video.');
  });

  it('should hand the video to the SMS composer with its quicktime mime type', async () => {
    const tree = render();
    await attach(tree, videoAsset(2 * MB), preparedVideo(2 * MB));

    act(() => {
      messageInput(tree).props.onChangeText('Watch this.');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Watch this.', {
      attachments: [
        { uri: 'file:///docs/attachment-1.mov', mimeType: 'video/quicktime', filename: 'IMG_0002.mov' },
      ],
    });
  });

  it('should warn before sending a large video and gate the text on confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = render();
    await attach(tree, videoAsset(12 * MB), preparedVideo(12 * MB));

    expect(text(tree)).toContain('is large for a text');

    act(() => {
      messageInput(tree).props.onChangeText('Watch this.');
    });
    await act(async () => {
      void byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(alert).toHaveBeenCalledWith('Large attachment', expect.any(String), expect.any(Array));
    expect(mockSendSMS).not.toHaveBeenCalled();

    alert.mockRestore();
  });
});

describe('MessagePerson audio attachment', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockContactPoints = [];
    mockLibraryResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = { uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', kind: 'image' };
    jest.clearAllMocks();
  });

  it('should offer the iOS-only audio file pick', () => {
    const tree = render();

    expect(byLabel(tree, 'Add audio file')).toBeDefined();
  });

  it('should hide BOTH attach controls on a non-iOS platform that cannot carry a text file', () => {
    // On a genuinely non-iOS platform with no desktop Messages bridge (Android),
    // the text leg can't carry any file, so the attach affordance is hidden
    // entirely — the same honest gate the desktop-web / no-MMS test covers.
    const original = Platform.OS;
    Platform.OS = 'android';

    try {
      const tree = render();

      expect(byLabel(tree, 'Add photo or video')).toBeUndefined();
      expect(byLabel(tree, 'Add audio file')).toBeUndefined();
    } finally {
      Platform.OS = original;
    }
  });

  it('should pick an existing audio file and warn honestly that it only leaves iOS Messages', async () => {
    mockDocumentResult = {
      canceled: false,
      assets: [{ uri: 'file:///cache/Memo.m4a', name: 'Memo.m4a', mimeType: 'audio/x-m4a', size: 900 * 1024 }],
    };
    mockPrepared = {
      uri: 'file:///docs/attachment-1.m4a',
      mimeType: 'audio/mp4',
      filename: 'Memo.m4a',
      kind: 'audio',
      size: 900 * 1024,
    };

    const tree = render();
    await act(async () => {
      await byLabel(tree, 'Add audio file')!.props.onPress();
    });

    const preview = byLabel(tree, 'Audio attachment');
    const rendered = text(tree);

    expect(mockGetDocument).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'audio/*', copyToCacheDirectory: true }),
    );
    expect(preview).toBeDefined();
    expect(rendered).toContain('Audio only sends from iOS Messages');
    expect(rendered).toContain('WhatsApp, Android, and desktop drop it');
  });

  it('should hand the audio file to the SMS composer on send', async () => {
    mockDocumentResult = {
      canceled: false,
      assets: [{ uri: 'file:///cache/Memo.m4a', name: 'Memo.m4a', mimeType: 'audio/x-m4a', size: 900 * 1024 }],
    };
    mockPrepared = {
      uri: 'file:///docs/attachment-1.m4a',
      mimeType: 'audio/mp4',
      filename: 'Memo.m4a',
      kind: 'audio',
      size: 900 * 1024,
    };

    const tree = render();
    await act(async () => {
      await byLabel(tree, 'Add audio file')!.props.onPress();
    });
    act(() => {
      messageInput(tree).props.onChangeText('Have a listen.');
    });
    await act(async () => {
      byLabel(tree, 'Preview message')!.props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Have a listen.', {
      attachments: [
        { uri: 'file:///docs/attachment-1.m4a', mimeType: 'audio/mp4', filename: 'Memo.m4a' },
      ],
    });
  });
});

describe('MessagePerson WhatsApp attachment caveat', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockContactPoints = [];
    mockLibraryResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = { uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', kind: 'image' };
    jest.clearAllMocks();
  });

  it('should replace the delivery note with a "won\'t ride along" caveat when WhatsApp is chosen', async () => {
    const tree = render();
    await attach(tree, { uri: 'file:///cache/pic.jpg', mimeType: 'image/jpeg', fileName: 'pic.jpg', type: 'image' }, {
      uri: 'file:///docs/attachment-1.jpg',
      mimeType: 'image/jpeg',
      filename: 'pic.jpg',
      kind: 'image',
    });

    act(() => {
      byLabel(tree, 'Send by WhatsApp')!.props.onPress();
    });

    const rendered = text(tree);

    expect(rendered).toContain("WhatsApp sends your message only");
    expect(rendered).toContain("won't ride along");
    expect(rendered).not.toContain('Each text carries the photo.');
  });
});
