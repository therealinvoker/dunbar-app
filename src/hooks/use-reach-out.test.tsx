/// <reference types="jest" />
import { Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { useReachOut } from './use-reach-out';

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
    expect(Linking.openURL).toHaveBeenCalledWith('mailto:jane@example.com');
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
