/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import RequestInfo from './request-info';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors/circles).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Single-contact mode: the pool is exactly this person, so the send loop runs
// once and the circle picker is hidden.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ personId: 'p1' }),
  useRouter: () => ({ back: jest.fn() }),
}));

// The local tracking row is the thing under test: it must only be written once a
// send is actually confirmed.
const mockCreateInfoRequest = jest.fn();
jest.mock('@/data/repository', () => ({
  createInfoRequest: (...args: unknown[]) => mockCreateInfoRequest(...args),
}));

const mockMint = jest.fn();
jest.mock('@/lib/info-request-sync', () => ({
  mintInfoRequest: (...args: unknown[]) => mockMint(...args),
}));

const mockSmsAvailable = jest.fn();
const mockSendSMS = jest.fn();
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => mockSmsAvailable(),
  sendSMSAsync: (...args: unknown[]) => mockSendSMS(...args),
}));

const mockComposeEmail = jest.fn();
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

jest.mock('@/hooks/use-name-order', () => ({
  useDisplayName: () => (name: string) => name,
}));

jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: 'Alex', setName: jest.fn() }),
}));

jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: jest.fn().mockResolvedValue('anon-1'),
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
  mailingAddress: undefined,
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  intervalDays: 30,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

let mockPeople: Person[] = [mockPerson];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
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
        <RequestInfo />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// The "Preview" button starts the send run; it has no accessibility label, so
// locate the pressable that renders the "Preview" text.
const previewButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      n.findAll((c) => c.children.includes('Preview')).length > 0,
  )[0];

beforeEach(() => {
  mockPeople = [mockPerson];
  mockCreateInfoRequest.mockReset().mockResolvedValue(undefined);
  mockMint.mockReset().mockResolvedValue(undefined);
  mockSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
});

describe('RequestInfo send-gated tracking', () => {
  it('should record + mint the request only after a text is actually sent', async () => {
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await previewButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    const reqArgs = mockCreateInfoRequest.mock.calls[0][0];
    expect(reqArgs.personId).toBe('p1');
    expect(reqArgs.medium).toBe('text');
    expect(mockMint).toHaveBeenCalledTimes(1);
  });

  it('should NOT record or mint a request when the composer is cancelled', async () => {
    mockSendSMS.mockResolvedValue({ result: 'cancelled' });
    const tree = render();

    await act(async () => {
      await previewButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it('should NOT record or mint a request when the SMS composer fails to open', async () => {
    mockSendSMS.mockRejectedValue(new Error('composer unavailable'));
    const tree = render();

    await act(async () => {
      await previewButton(tree).props.onPress();
    });

    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe('RequestInfo preview gating (single contact)', () => {
  // A contact for whom we already have every default requested field
  // (mailing address + birthday), plus a phone so they are reachable.
  const fullyKnownPerson: Person = {
    ...mockPerson,
    mailingAddress: '123 Main St',
    birthday: { month: 4, day: 12, year: 1990 },
  };

  it('should keep the preview button enabled when all requested info is present', () => {
    mockPeople = [fullyKnownPerson];

    const tree = render();

    const button = previewButton(tree);
    expect(button.props.disabled).toBe(false);
  });

  it('should open the composer when previewing a contact whose info we already have', async () => {
    mockPeople = [fullyKnownPerson];
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await previewButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
  });
});
