/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import MessagePerson from './message-person';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the screen
// can render in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Force the "SMS attachments unsupported" condition — the exact gate that fires
// on desktop-web (and Android), where `SMS_ATTACHMENTS_SUPPORTED` is false. The
// real module resolves it from `Platform.OS === 'ios'` (true under jest-expo), so
// we override JUST that flag while keeping `smsResultCountsAsSent` real. Platform
// stays ios so the sheet renders inline rather than through the desktop-only
// SidePanel (whose native stub renders nothing) — this isolates the `showPhoto`
// gate, which is what actually hides the attach control when a text can't carry a
// file. A desktop-web text send genuinely can't deliver an attachment: expo-sms
// is iOS-only, and the desktop `sms:`/`imessage:` hand-off drops even the body
// (see lib/desktop-text.ts), so offering an attach control here would be faking a
// capability that silently drops the file.
jest.mock('@/lib/composer-result', () => ({
  ...jest.requireActual('@/lib/composer-result'),
  SMS_ATTACHMENTS_SUPPORTED: false,
}));

let mockParams: { id: string; channel?: string } = { id: 'p1' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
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

jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(false)),
  sendSMSAsync: jest.fn(() => Promise.resolve({ result: 'sent' })),
}));

jest.mock('@/data/repository', () => ({
  addTouchpoint: jest.fn(),
  setPreferredTextChannel: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: () => Promise.resolve('ref123'),
}));

jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true })),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true })),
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

describe('MessagePerson attachment gating when texts cannot carry a file (desktop-web / Android)', () => {
  beforeEach(() => {
    mockParams = { id: 'p1' };
    mockPerson = person;
    jest.clearAllMocks();
  });

  it('should HIDE the photo/video attach control on the text channel — honestly not offering an undeliverable attach', () => {
    const tree = render();

    // The sheet still opens on the Messages text channel...
    expect(byLabel(tree, 'Send by Messages')).toBeDefined();
    // ...but with no way to attach a file that the text leg would only drop.
    expect(byLabel(tree, 'Add photo or video')).toBeUndefined();
    expect(byLabel(tree, 'Add audio file')).toBeUndefined();
  });

  it('should still offer the attach control on the email channel, where the file rides along', () => {
    // Mail attachments are carried by the composer on every platform, so the
    // email channel keeps the attach affordance even when SMS attachments are
    // unsupported — the gate is per-channel, not a blanket hide.
    mockParams = { id: 'p1', channel: 'email' };

    const tree = render();

    expect(byLabel(tree, 'Add photo or video')).toBeDefined();
  });
});
