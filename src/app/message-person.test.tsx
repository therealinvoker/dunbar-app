/// <reference types="jest" />
import { Linking } from 'react-native';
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

// The attachment helpers touch the filesystem (no native fs under Jest); stub
// them so the shared-image prefill effect resolves deterministically.
const mockPrepare = jest.fn((_input: { uri: string }) =>
  Promise.resolve({ uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg' }),
);
jest.mock('@/lib/attachment', () => ({
  prepareImageAttachment: (input: { uri: string }) => mockPrepare(input),
  resolveAttachmentNaming: () => ({ mimeType: 'image/jpeg', extension: 'jpg', filename: 'photo.jpg' }),
  toSmsAttachments: (image: { uri: string; mimeType: string; filename: string } | null) =>
    image ? { attachments: [image] } : undefined,
}));

// `mock`-prefixed names are allowed inside a jest.mock factory; drive the person
// the screen loads (undefined exercises the "not found" fallback) and any extra
// contact points (a secondary email exercises the contact-point fallback).
let mockPerson: Person | undefined;
let mockContactPoints: ContactPoint[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePerson: () => mockPerson,
  useContactPoints: () => mockContactPoints,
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

const mockSendSMS = jest.fn((_recipients: string[], _body: string) =>
  Promise.resolve({ result: 'sent' as const }),
);
jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  sendSMSAsync: (recipients: string[], body: string) => mockSendSMS(recipients, body),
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

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('MessagePerson', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockContactPoints = [];
    mockStarterPicker.props = null;
    jest.clearAllMocks();
  });

  it('should start empty and show the personalized reach-out greeting as a placeholder tip', () => {
    const tree = render();

    const input = messageInput(tree);

    expect(input.props.value).toBe('');
    expect(input.props.placeholder).toBe('Hi Jane, thinking of you…');
  });

  it('should render the recipient name and an Add photo control for a text compose', () => {
    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Jane Doe');
    expect(json).toContain('Add photo');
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

    expect(input.props.value).toContain(
      'https://apps.apple.com/ca/app/dunbar-415e51/id6785679511?ref=ref123',
    );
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

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'See you Friday!');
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

  it('should attach a shared image as the compose photo', async () => {
    mockParams = { id: 'p1', imageUri: 'file:///shared.jpg' };

    const tree = render();
    await flush();

    const remove = byLabel(tree, 'Remove photo');

    expect(mockPrepare).toHaveBeenCalledWith({ uri: 'file:///shared.jpg' });
    expect(remove).toBeDefined();
  });
});
