/// <reference types="jest" />
import { Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { useReachOut } from './use-reach-out';

// use-reach-out transitively imports the email-client registry, which loads the
// data store + SQLite-backed db; the db has no native binding under Jest, so stub
// it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture the InputDialog's props so tests can drive the "add a number" prompt
// (Save & open) without rendering the real, theme-backed modal.
const mockDialog = { props: null as Record<string, any> | null };
jest.mock('@/components/InputDialog', () => ({
  InputDialog: (props: Record<string, any>) => {
    mockDialog.props = props;
    return null;
  },
}));

// Capture the conversation-starter picker's props so tests can drive a starter
// selection without rendering the real, theme-backed sheet.
const mockStarterPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/ConversationStarterPicker', () => ({
  ConversationStarterPicker: (props: Record<string, any>) => {
    mockStarterPicker.props = props;
    return null;
  },
}));

// Capture the long-press reach-out options sheet's props so tests can drive its
// actions (Conversation starter / Send / Compose) without rendering the sheet.
const mockReachOutMenu = { props: null as Record<string, any> | null };
jest.mock('@/components/ReachOutMenu', () => ({
  ReachOutMenu: (props: Record<string, any>) => {
    mockReachOutMenu.props = props;
    return null;
  },
}));

// Native composers used by the starter path — stubbed to a successful send so
// the touchpoint-logging + prefilled-body assertions are deterministic.
const mockSendSMS = jest.fn((_recipients: string[], _body: string) =>
  Promise.resolve({ result: 'sent' as const }),
);
jest.mock('expo-sms', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  sendSMSAsync: (recipients: string[], body: string) => mockSendSMS(recipients, body),
}));

const mockComposeMail = jest.fn((_opts: Record<string, unknown>) =>
  Promise.resolve({ status: 'sent' }),
);
jest.mock('expo-mail-composer', () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  composeAsync: (opts: Record<string, unknown>) => mockComposeMail(opts),
  MailComposerStatus: { SENT: 'sent', SAVED: 'saved', CANCELLED: 'cancelled' },
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: (args: unknown) => mockPush(args) }),
}));

// Email now routes through the shared chosen-email-app composer. Capture its
// calls and resolve to a launched ('sent') hand-off so the touchpoint logs; the
// first-run picker + per-client routing are covered by dedicated tests.
const mockComposeEmail = jest.fn((_params: Record<string, unknown>) =>
  Promise.resolve({ outcome: 'sent' as const, client: 'apple' as const }),
);
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({
    composeEmail: (params: Record<string, unknown>) => mockComposeEmail(params),
    picker: null,
  }),
}));

// The Assistant launcher has its own hook test; capture startAssistant so the
// "Request" action can be asserted, and keep its dialog inert.
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

const mockAddTouchpoint = jest.fn((_id: string, _channel: string) => undefined);
const mockSetContactDetail = jest.fn((_id: string, _field: string, _value: string) =>
  Promise.resolve(),
);
jest.mock('@/data/repository', () => ({
  addTouchpoint: (id: string, channel: string) => mockAddTouchpoint(id, channel),
  setContactDetail: (id: string, field: string, value: string) =>
    mockSetContactDetail(id, field, value),
}));

const basePerson: Person = {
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
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

type Api = ReturnType<typeof useReachOut>;

// Render the hook inside a throwaway component, exposing its latest return value
// (and the dialog element, which registers the mocked InputDialog's props).
function mountHook(person: Person | undefined): { api: () => Api } {
  const ref: { current: Api | null } = { current: null };
  function Harness() {
    ref.current = useReachOut(person);
    return ref.current.dialog;
  }
  act(() => {
    TestRenderer.create(<Harness />);
  });
  return { api: () => ref.current as Api };
}

describe('useReachOut', () => {
  beforeEach(() => {
    mockDialog.props = null;
    mockStarterPicker.props = null;
    mockReachOutMenu.props = null;
    // jest-expo's Linking mock persists its call log across tests, so clear all
    // mock state before re-establishing the spies for a clean slate.
    jest.clearAllMocks();
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  it('should open native SMS on a text tap', async () => {
    const { api } = mountHook(basePerson);

    await act(async () => {
      api().reachOut('text');
    });

    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should open the custom composer route on a text long-press', () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutCompose('text');
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1' },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('should keep call and email on the native path', async () => {
    const withEmail: Person = { ...basePerson, email: 'jane@example.com' };
    const { api } = mountHook(withEmail);

    await act(async () => {
      api().reachOut('call');
    });
    await act(async () => {
      api().reachOut('email');
    });

    expect(Linking.openURL).toHaveBeenCalledWith('tel:5551234567');
    // Email now hands off to the user's chosen email app (no direct mailto:).
    expect(mockComposeEmail).toHaveBeenCalledWith({ to: 'jane@example.com', body: undefined });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should resume to native SMS after adding a missing number from a tap', async () => {
    const { api } = mountHook({ ...basePerson, phone: undefined });

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.visible).toBe(true);

    await act(async () => {
      mockDialog.props?.onSubmit('5559998888');
    });

    expect(mockSetContactDetail).toHaveBeenCalledWith('p1', 'phone', '5559998888');
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5559998888');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should resume to the composer after adding a missing number from a long-press', async () => {
    const { api } = mountHook({ ...basePerson, phone: undefined });

    act(() => {
      api().reachOutCompose('text');
    });

    expect(mockDialog.props?.visible).toBe(true);

    await act(async () => {
      mockDialog.props?.onSubmit('5559998888');
    });

    expect(mockSetContactDetail).toHaveBeenCalledWith('p1', 'phone', '5559998888');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1' },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('should ask the Assistant for a missing phone when Request is tapped from a text prompt', () => {
    const { api } = mountHook({ ...basePerson, phone: undefined });

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.visible).toBe(true);

    act(() => {
      mockDialog.props?.onSecondary();
    });

    expect(mockStartAssistant).toHaveBeenCalledWith({
      personId: 'p1',
      presetFields: ['phone'],
      lockFields: true,
    });
    expect(mockSetContactDetail).not.toHaveBeenCalled();
  });

  it('should open the starter picker and text a personalized starter on selection', async () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutStarter('text');
    });

    expect(mockStarterPicker.props?.visible).toBe(true);
    // The picker gets the person's name so it can render a natural preview; the
    // value returned by onSelect stays raw (asserted below via the token swap).
    expect(mockStarterPicker.props?.previewName).toBe('Jane Doe');

    await act(async () => {
      mockStarterPicker.props?.onSelect('Hey {firstname}, thinking of you…');
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Hey Jane, thinking of you…');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
    expect(mockStarterPicker.props?.visible).toBe(false);
  });

  it('should open the reach-out menu on a text long-press and reach the starter picker from it', async () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutMenu('text');
    });

    // The sheet opens for the text channel and offers the in-app composer.
    expect(mockReachOutMenu.props?.channel).toBe('text');
    expect(mockReachOutMenu.props?.onCompose).toBeInstanceOf(Function);

    act(() => {
      mockReachOutMenu.props?.onStarter();
    });

    // Choosing "Conversation starter" closes the sheet and opens the picker.
    expect(mockReachOutMenu.props?.channel).toBe(null);
    expect(mockStarterPicker.props?.visible).toBe(true);

    await act(async () => {
      mockStarterPicker.props?.onSelect('Long time no talk {firstname}…');
    });

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Long time no talk Jane…');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should open the reach-out menu on an email long-press and route the starter to email', async () => {
    const withEmail: Person = { ...basePerson, email: 'jane@example.com' };
    const { api } = mountHook(withEmail);

    act(() => {
      api().reachOutMenu('email');
    });

    // Email has no in-app composer, so the sheet omits that action.
    expect(mockReachOutMenu.props?.channel).toBe('email');
    expect(mockReachOutMenu.props?.onCompose).toBeUndefined();

    act(() => {
      mockReachOutMenu.props?.onStarter();
    });

    await act(async () => {
      mockStarterPicker.props?.onSelect('Congrats {firstname}!');
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      body: 'Congrats Jane!',
    });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should start a native text from the menu Send action', async () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutMenu('text');
    });

    await act(async () => {
      mockReachOutMenu.props?.onSend();
    });

    expect(mockReachOutMenu.props?.channel).toBe(null);
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should open the in-app composer from the menu Compose action', () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutMenu('text');
    });

    act(() => {
      mockReachOutMenu.props?.onCompose();
    });

    expect(mockReachOutMenu.props?.channel).toBe(null);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1' },
    });
  });

  it('should email a personalized starter when the starter channel is email', async () => {
    const withEmail: Person = { ...basePerson, email: 'jane@example.com' };
    const { api } = mountHook(withEmail);

    act(() => {
      api().reachOutStarter('email');
    });

    await act(async () => {
      mockStarterPicker.props?.onSelect('Congrats {firstname}!');
    });

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      body: 'Congrats Jane!',
    });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should prompt for a missing number then text the chosen starter once saved', async () => {
    const { api } = mountHook({ ...basePerson, phone: undefined });

    act(() => {
      api().reachOutStarter('text');
    });

    await act(async () => {
      mockStarterPicker.props?.onSelect('Long time no talk…');
    });

    expect(mockDialog.props?.visible).toBe(true);
    expect(mockSendSMS).not.toHaveBeenCalled();

    await act(async () => {
      mockDialog.props?.onSubmit('5559998888');
    });

    expect(mockSetContactDetail).toHaveBeenCalledWith('p1', 'phone', '5559998888');
    expect(mockSendSMS).toHaveBeenCalledWith(['5559998888'], 'Long time no talk…');
  });

  it('should ask the Assistant for a missing email when Request is tapped from an email prompt', () => {
    const { api } = mountHook({ ...basePerson, phone: undefined, email: undefined });

    act(() => {
      api().reachOut('email');
    });

    expect(mockDialog.props?.visible).toBe(true);

    act(() => {
      mockDialog.props?.onSecondary();
    });

    expect(mockStartAssistant).toHaveBeenCalledWith({
      personId: 'p1',
      presetFields: ['email'],
      lockFields: true,
    });
  });
});
