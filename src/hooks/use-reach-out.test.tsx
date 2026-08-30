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

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: (args: unknown) => mockPush(args) }),
}));

// Capture the TextClientPicker's props so tests can drive the channel chooser
// (contextual first-ask + the "change" glyph) without rendering the real sheet.
const mockTextPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/TextClientPicker', () => ({
  TextClientPicker: (props: Record<string, any>) => {
    mockTextPicker.props = props;
    return null;
  },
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
const mockSetPreferredTextChannel = jest.fn((_id: string, _channel: string) => Promise.resolve());
// The global-default resolver (via `text-client.getDefaultTextChannelSync`) reads
// this on the text send path; default it to unset so the base tests keep today's
// "ask on first tap" behavior. Dedicated tests below set a concrete default.
const mockGetSettingSync = jest.fn((_key: string): string | undefined => undefined);
jest.mock('@/data/repository', () => ({
  addTouchpoint: (id: string, channel: string) => mockAddTouchpoint(id, channel),
  setContactDetail: (id: string, field: string, value: string) =>
    mockSetContactDetail(id, field, value),
  setPreferredTextChannel: (id: string, channel: string) =>
    mockSetPreferredTextChannel(id, channel),
  getSettingSync: (key: string) => mockGetSettingSync(key),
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
function mountHook(person: Person | undefined, fallbackEmail?: string): { api: () => Api } {
  const ref: { current: Api | null } = { current: null };
  function Harness() {
    ref.current = useReachOut(person, undefined, fallbackEmail);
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
    mockTextPicker.props = null;
    // jest-expo's Linking mock persists its call log across tests, so clear all
    // mock state before re-establishing the spies for a clean slate.
    jest.clearAllMocks();
    // Default the global messaging-app setting to unset (⇒ "ask") for the base
    // suite; the global-default suite overrides it per test.
    mockGetSettingSync.mockReset().mockReturnValue(undefined);
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  it('should open the channel chooser on the first text tap (no channel chosen)', async () => {
    const { api } = mountHook(basePerson);

    await act(async () => {
      api().reachOut('text');
    });

    const picker = mockTextPicker.props;

    expect(picker?.visible).toBe(true);
    expect(picker?.selectedId).toBeUndefined();
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).not.toHaveBeenCalled();
  });

  it('should persist the pick and send via Messages when Messages is chosen', async () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOut('text');
    });
    await act(async () => {
      mockTextPicker.props?.onSelect('messages');
    });

    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'messages');
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should persist the pick and deep-link WhatsApp when WhatsApp is chosen', async () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOut('text');
    });
    await act(async () => {
      mockTextPicker.props?.onSelect('whatsapp');
    });
    const url = (Linking.openURL as jest.Mock).mock.calls[0][0];

    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'whatsapp');
    expect(url).toContain('whatsapp://send?phone=15551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should send straight through a remembered Messages channel without the chooser', async () => {
    const remembered: Person = { ...basePerson, preferredTextChannel: 'messages' };
    const { api } = mountHook(remembered);

    await act(async () => {
      api().reachOut('text');
    });

    expect(mockTextPicker.props?.visible).toBe(false);
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should deep-link straight through a remembered WhatsApp channel without the chooser', async () => {
    const remembered: Person = { ...basePerson, preferredTextChannel: 'whatsapp' };
    const { api } = mountHook(remembered);

    await act(async () => {
      api().reachOut('text');
    });
    const url = (Linking.openURL as jest.Mock).mock.calls[0][0];

    expect(mockTextPicker.props?.visible).toBe(false);
    expect(url).toContain('whatsapp://send?phone=15551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should surface the resolved text channel', () => {
    const remembered: Person = { ...basePerson, preferredTextChannel: 'whatsapp' };
    const { api } = mountHook(remembered);

    const { textChannel } = api();

    expect(textChannel).toBe('whatsapp');
  });

  it('should surface the GLOBAL default as the glyph channel when nothing per-friend is set', () => {
    // The complaint: a friend with only a global default showed no glyph. The
    // glyph now reflects the global default (Settings ▸ Messaging app).
    mockGetSettingSync.mockReturnValue('whatsapp');
    const { api } = mountHook(basePerson);

    expect(api().textChannel).toBe('whatsapp');
  });

  it('should surface the LAST text medium as the glyph channel over the global default', () => {
    mockGetSettingSync.mockReturnValue('messages');
    const lastWhatsapp: Person = {
      ...basePerson,
      touchpoints: [
        { id: 't1', kind: 'Texted', detail: '', daysAgo: 2, whenLabel: '2d', channel: 'whatsapp' },
        { id: 't2', kind: 'Texted', detail: '', daysAgo: 30, whenLabel: '30d', channel: 'imessage' },
      ],
    };
    const { api } = mountHook(lastWhatsapp);

    expect(api().textChannel).toBe('whatsapp');
  });

  it('should show NO glyph channel when nothing is decided (ask / unset, no history)', () => {
    mockGetSettingSync.mockReturnValue(undefined);
    const { api } = mountHook(basePerson);

    expect(api().textChannel).toBeUndefined();
  });

  it('should send via the LAST text medium over the global default on a first tap', async () => {
    // Global default is Messages, but we last talked on WhatsApp: the tap opens
    // WhatsApp without the chooser (no per-friend override needed).
    mockGetSettingSync.mockReturnValue('messages');
    const lastWhatsapp: Person = {
      ...basePerson,
      touchpoints: [
        { id: 't1', kind: 'Texted', detail: '', daysAgo: 1, whenLabel: '1d', channel: 'whatsapp' },
      ],
    };
    const { api } = mountHook(lastWhatsapp);

    await act(async () => {
      api().reachOut('text');
    });
    const url = (Linking.openURL as jest.Mock).mock.calls[0][0];

    expect(mockTextPicker.props?.visible).toBe(false);
    expect(url).toContain('whatsapp://send?phone=15551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should persist a switched channel from the glyph without sending', async () => {
    const remembered: Person = { ...basePerson, preferredTextChannel: 'messages' };
    const { api } = mountHook(remembered);

    act(() => {
      api().changeTextChannel();
    });

    const opened = mockTextPicker.props;

    expect(opened?.visible).toBe(true);
    expect(opened?.selectedId).toBe('messages');

    await act(async () => {
      mockTextPicker.props?.onSelect('whatsapp');
    });

    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'whatsapp');
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).not.toHaveBeenCalled();
  });

  it('should open the in-app composer for the text channel on a text long-press', () => {
    const { api } = mountHook(basePerson);

    act(() => {
      api().reachOutCompose('text');
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1', channel: 'text' },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('should open the in-app composer for the email channel on an email long-press', () => {
    const withEmail: Person = { ...basePerson, email: 'jane@example.com' };
    const { api } = mountHook(withEmail);

    act(() => {
      api().reachOutCompose('email');
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1', channel: 'email' },
    });
    expect(mockComposeEmail).not.toHaveBeenCalled();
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
    expect(mockComposeEmail).toHaveBeenCalledWith({ to: 'jane@example.com' });
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'email');
  });

  it('should lead the no-phone modal with "Email them" and open imessage:<email> when chosen (text tap)', async () => {
    const emailOnly: Person = { ...basePerson, phone: undefined, email: 'jane@example.com' };
    const { api } = mountHook(emailOnly);

    act(() => {
      api().reachOut('text');
    });

    // The no-phone modal is shown (not auto-routed) with the "No phone number"
    // title + personalized subtext, leads with the captioned email option,
    // bridges to the phone path with "or,", and no longer offers Request — the
    // user chooses.
    expect(mockDialog.props?.visible).toBe(true);
    expect(mockDialog.props?.title).toBe('No phone number');
    expect(mockDialog.props?.message).toBe("We don't have a phone number for Jane Doe");
    expect(mockDialog.props?.topOptionCaption).toBe('Try their email in Messages');
    expect(mockDialog.props?.topOptionLabel).toBe('Email them');
    expect(mockDialog.props?.dividerLabel).toBe('or,');
    expect(mockDialog.props?.placeholder).toBe('add phone…');
    expect(mockDialog.props?.secondaryLabel).toBeUndefined();
    expect(Linking.openURL).not.toHaveBeenCalled();

    await act(async () => {
      mockDialog.props?.onTopOption();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('imessage:jane@example.com');
    expect(mockComposeEmail).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should offer the contact-point email in the no-phone modal when the primary email is empty', async () => {
    const emailInContactPoints: Person = { ...basePerson, phone: undefined, email: undefined };
    const { api } = mountHook(emailInContactPoints, 'secondary@example.com');

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.topOptionLabel).toBe('Email them');

    await act(async () => {
      mockDialog.props?.onTopOption();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('imessage:secondary@example.com');
    expect(mockComposeEmail).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should prefer the primary email over a contact-point email for the "Try Messages with email" option', async () => {
    const emailOnly: Person = { ...basePerson, phone: undefined, email: 'primary@example.com' };
    const { api } = mountHook(emailOnly, 'secondary@example.com');

    act(() => {
      api().reachOut('text');
    });

    await act(async () => {
      mockDialog.props?.onTopOption();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('imessage:primary@example.com');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should also lead with "Email them" from a text long-press for a friend with an email but no phone', async () => {
    const emailOnly: Person = { ...basePerson, phone: undefined, email: 'jane@example.com' };
    const { api } = mountHook(emailOnly);

    act(() => {
      api().reachOutCompose('text');
    });

    expect(mockDialog.props?.visible).toBe(true);
    expect(mockDialog.props?.topOptionLabel).toBe('Email them');

    await act(async () => {
      mockDialog.props?.onTopOption();
    });

    expect(Linking.openURL).toHaveBeenCalledWith('imessage:jane@example.com');
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should keep add-phone-only (no email option, no Request) on a text tap when the friend has neither phone nor email', () => {
    const noDetails: Person = { ...basePerson, phone: undefined, email: undefined };
    const { api } = mountHook(noDetails);

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.visible).toBe(true);
    expect(mockDialog.props?.title).toBe('No phone number');
    expect(mockDialog.props?.topOptionCaption).toBeUndefined();
    expect(mockDialog.props?.topOptionLabel).toBeUndefined();
    expect(mockDialog.props?.dividerLabel).toBeUndefined();
    expect(mockDialog.props?.secondaryLabel).toBeUndefined();
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should open the channel chooser after adding a missing number from a tap', async () => {
    const { api } = mountHook({ ...basePerson, phone: undefined });

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.visible).toBe(true);

    await act(async () => {
      mockDialog.props?.onSubmit('5559998888');
    });

    expect(mockSetContactDetail).toHaveBeenCalledWith('p1', 'phone', '5559998888');
    // No channel chosen yet, so the just-added number routes into the chooser;
    // picking Messages then sends to it.
    expect(mockTextPicker.props?.visible).toBe(true);

    await act(async () => {
      mockTextPicker.props?.onSelect('messages');
    });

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
      params: { id: 'p1', channel: 'text' },
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('should resume to the email composer after adding a missing email from a long-press', async () => {
    const { api } = mountHook({ ...basePerson, email: undefined });

    act(() => {
      api().reachOutCompose('email');
    });

    expect(mockDialog.props?.visible).toBe(true);

    await act(async () => {
      mockDialog.props?.onSubmit('jane@example.com');
    });

    expect(mockSetContactDetail).toHaveBeenCalledWith('p1', 'email', 'jane@example.com');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-person',
      params: { id: 'p1', channel: 'email' },
    });
  });

  it('should not offer Request on the no-phone modal (text prompt)', () => {
    const { api } = mountHook({ ...basePerson, phone: undefined, email: 'jane@example.com' });

    act(() => {
      api().reachOut('text');
    });

    expect(mockDialog.props?.visible).toBe(true);
    expect(mockDialog.props?.secondaryLabel).toBeUndefined();
    expect(mockDialog.props?.onSecondary).toBeUndefined();
  });

  it('should send straight via the global WhatsApp default on a first tap (no per-friend channel)', async () => {
    mockGetSettingSync.mockReturnValue('whatsapp');
    const { api } = mountHook(basePerson);

    await act(async () => {
      api().reachOut('text');
    });
    const url = (Linking.openURL as jest.Mock).mock.calls[0][0];

    // No chooser: the global default resolves the channel outright.
    expect(mockTextPicker.props?.visible).toBe(false);
    expect(url).toContain('whatsapp://send?phone=15551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should send straight via the global Messages default on a first tap (no per-friend channel)', async () => {
    mockGetSettingSync.mockReturnValue('messages');
    const { api } = mountHook(basePerson);

    await act(async () => {
      api().reachOut('text');
    });

    expect(mockTextPicker.props?.visible).toBe(false);
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
    expect(mockAddTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should let a per-friend channel WIN over the global default', async () => {
    mockGetSettingSync.mockReturnValue('whatsapp');
    const remembered: Person = { ...basePerson, preferredTextChannel: 'messages' };
    const { api } = mountHook(remembered);

    await act(async () => {
      api().reachOut('text');
    });

    // Per-friend Messages beats the global WhatsApp default.
    expect(mockTextPicker.props?.visible).toBe(false);
    expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
  });

  it('should still open the chooser when the global default is "ask"', async () => {
    mockGetSettingSync.mockReturnValue('ask');
    const { api } = mountHook(basePerson);

    await act(async () => {
      api().reachOut('text');
    });

    expect(mockTextPicker.props?.visible).toBe(true);
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('should ask the Assistant for a missing email when Request is tapped from an email prompt', () => {
    const { api } = mountHook({ ...basePerson, phone: undefined, email: undefined });

    act(() => {
      api().reachOut('email');
    });

    expect(mockDialog.props?.visible).toBe(true);
    expect(mockDialog.props?.secondaryLabel).toBe('Request');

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
