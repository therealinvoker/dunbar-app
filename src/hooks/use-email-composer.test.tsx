/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import type { EmailClientId, EmailSendResult } from '@/lib/email-client';

import { useEmailComposer } from './use-email-composer';

// Capture the picker's props so tests can drive selection / cancel without
// rendering the real, theme-backed sheet.
const mockPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/EmailClientPicker', () => ({
  EmailClientPicker: (props: Record<string, any>) => {
    mockPicker.props = props;
    return null;
  },
}));

const mockGetPreferredSync = jest.fn<EmailClientId | undefined, []>();
const mockSetPreferred = jest.fn((_id: EmailClientId) => Promise.resolve());
const mockSend = jest.fn((_params: unknown, _opts: unknown) =>
  Promise.resolve<EmailSendResult>({ outcome: 'opened', client: 'gmail' }),
);
jest.mock('@/lib/email-client', () => ({
  getPreferredEmailClientSync: () => mockGetPreferredSync(),
  setPreferredEmailClient: (id: EmailClientId) => mockSetPreferred(id),
  sendEmailViaPreferredClient: (params: unknown, opts: unknown) => mockSend(params, opts),
}));

type Api = ReturnType<typeof useEmailComposer>;

// Render the hook inside a throwaway component, exposing its latest return value
// (and the picker element, which registers the mocked EmailClientPicker's props).
function mountHook(): { api: () => Api } {
  const ref: { current: Api | null } = { current: null };
  function Harness() {
    ref.current = useEmailComposer();
    return ref.current.picker;
  }
  act(() => {
    TestRenderer.create(<Harness />);
  });
  return { api: () => ref.current as Api };
}

describe('useEmailComposer', () => {
  beforeEach(() => {
    mockPicker.props = null;
    mockGetPreferredSync.mockReset().mockReturnValue(undefined);
    mockSetPreferred.mockClear();
    mockSend.mockClear();
  });

  it('should keep the picker hidden until a first-run send is triggered', () => {
    mountHook();

    expect(mockPicker.props?.visible).toBe(false);
  });

  it('should send straight through the chosen client without prompting when one is stored', async () => {
    mockGetPreferredSync.mockReturnValue('outlook');
    const { api } = mountHook();

    let result: EmailSendResult | null = null;
    await act(async () => {
      result = await api().composeEmail({ to: 'jane@example.com', body: 'Hi' });
    });

    expect(mockSend).toHaveBeenCalledWith(
      { to: 'jane@example.com', body: 'Hi' },
      { client: 'outlook' },
    );
    expect(mockPicker.props?.visible).toBe(false);
    expect(mockSetPreferred).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: 'opened', client: 'gmail' });
  });

  it('should open the picker on the first send and complete it after a choice', async () => {
    const { api } = mountHook();

    let pending!: Promise<EmailSendResult | null>;
    act(() => {
      pending = api().composeEmail({ to: 'jane@example.com', body: 'Hi' });
    });

    // First run: the sheet is shown and the send is deferred until a choice.
    expect(mockPicker.props?.visible).toBe(true);
    expect(mockSend).not.toHaveBeenCalled();

    let result: EmailSendResult | null = null;
    await act(async () => {
      mockPicker.props?.onSelect('gmail');
      result = await pending;
    });

    // The choice is persisted, the send runs through it, and the sheet closes.
    expect(mockSetPreferred).toHaveBeenCalledWith('gmail');
    expect(mockSend).toHaveBeenCalledWith(
      { to: 'jane@example.com', body: 'Hi' },
      { client: 'gmail' },
    );
    expect(mockPicker.props?.visible).toBe(false);
    expect(result).toEqual({ outcome: 'opened', client: 'gmail' });
  });

  it('should open the first-run picker on web too (desktop chooses Apple/Gmail/Outlook)', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    const { api } = mountHook();

    let pending!: Promise<EmailSendResult | null>;
    act(() => {
      pending = api().composeEmail({ to: 'jane@example.com', body: 'Hi' });
    });

    // Web no longer bypasses the sheet — the desktop picker offers Apple/Gmail/Outlook.
    expect(mockPicker.props?.visible).toBe(true);
    expect(mockSend).not.toHaveBeenCalled();

    let result: EmailSendResult | null = null;
    await act(async () => {
      mockPicker.props?.onSelect('gmail');
      result = await pending;
    });

    expect(mockSetPreferred).toHaveBeenCalledWith('gmail');
    expect(mockSend).toHaveBeenCalledWith({ to: 'jane@example.com', body: 'Hi' }, { client: 'gmail' });
    expect(mockPicker.props?.visible).toBe(false);
    expect(result).toEqual({ outcome: 'opened', client: 'gmail' });

    Platform.OS = originalOS;
  });

  it('should resolve to null and not send when the first-run picker is dismissed', async () => {
    const { api } = mountHook();

    let pending!: Promise<EmailSendResult | null>;
    act(() => {
      pending = api().composeEmail({ to: 'jane@example.com', body: 'Hi' });
    });

    let result: EmailSendResult | null = { outcome: 'sent', client: 'apple' };
    await act(async () => {
      mockPicker.props?.onCancel();
      result = await pending;
    });

    expect(result).toBeNull();
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSetPreferred).not.toHaveBeenCalled();
    expect(mockPicker.props?.visible).toBe(false);
  });
});
