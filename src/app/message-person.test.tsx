/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import MessagePerson from './message-person';

// The theme hook (via the repository) imports the SQLite-backed db at load
// time, which has no native binding under Jest. Stub it to the no-db path so
// the screen can render in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route params (id + channel) without a router root.
let mockParams: { id: string; channel?: string } = { id: 'p1' };
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

// `mock`-prefixed names are allowed inside a jest.mock factory; drive the person
// the screen loads (undefined exercises the "not found" fallback).
let mockPerson: Person | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePerson: () => mockPerson,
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
jest.mock('@/data/repository', () => ({
  addTouchpoint: (id: string, channel: string) => mockAddTouchpoint(id, channel),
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

const messageInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.placeholder === 'Write a message…');

describe('MessagePerson', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    mockStarterPicker.props = null;
    jest.clearAllMocks();
  });

  it('should pre-fill the standard reach-out message personalized to the recipient', () => {
    const tree = render();

    const input = messageInput(tree);

    expect(input.props.value).toBe('Hi Jane, thinking of you…');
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

  it('should text the composed message via SMS when Preview is tapped', async () => {
    const tree = render();

    const send = byLabel(tree, 'Preview message');
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Hi Jane, thinking of you…');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(mockBack).toHaveBeenCalled();
  });

  it('should route an email compose through the chosen email app with a subject field', async () => {
    mockParams = { id: 'p1', channel: 'email' };

    const tree = render();

    const subject = tree.root.find((n) => n.props.placeholder === 'Optional email subject');
    act(() => {
      subject.props.onChangeText('Hello');
    });

    const send = byLabel(tree, 'Preview email');
    await act(async () => {
      send!.props.onPress();
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      subject: 'Hello',
      body: 'Hi Jane, thinking of you…',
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
});
