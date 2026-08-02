/// <reference types="jest" />
import { Linking } from 'react-native';

import {
  buildDesktopMessagesUrl,
  buildSmsUrl,
  openDesktopTextComposer,
  sendDesktopMessage,
} from './desktop-text';

const mockSetString = jest.fn();
jest.mock('expo-clipboard', () => ({
  setStringAsync: (...args: unknown[]) => mockSetString(...args),
}));

const openURLSpy = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  mockSetString.mockReset().mockResolvedValue(undefined);
  openURLSpy.mockReset().mockResolvedValue(true as unknown as void);
});

describe('buildSmsUrl', () => {
  it('should build the sms: scheme the desktop preload forwards to macOS Messages', () => {
    const url = buildSmsUrl('5551234567');

    expect(url).toBe('sms:5551234567');
  });
});

describe('buildDesktopMessagesUrl', () => {
  it('should use the sms: scheme for a phone-number handle', () => {
    const url = buildDesktopMessagesUrl('5551234567');

    expect(url).toBe('sms:5551234567');
  });

  it('should use the imessage: scheme for an email handle (Messages routes it as an iMessage participant)', () => {
    const url = buildDesktopMessagesUrl('jane@example.com');

    expect(url).toBe('imessage:jane@example.com');
  });
});

describe('openDesktopTextComposer', () => {
  it('should copy the body and open the Messages conversation, returning true on a successful open', async () => {
    const opened = await openDesktopTextComposer('5551234567', 'hi with a link');

    expect(mockSetString).toHaveBeenCalledWith('hi with a link');
    expect(openURLSpy).toHaveBeenCalledWith('sms:5551234567');
    expect(opened).toBe(true);
  });

  it('should open an email handle via the imessage: scheme', async () => {
    const opened = await openDesktopTextComposer('jane@example.com', 'hi with a link');

    expect(mockSetString).toHaveBeenCalledWith('hi with a link');
    expect(openURLSpy).toHaveBeenCalledWith('imessage:jane@example.com');
    expect(opened).toBe(true);
  });

  it('should still copy the body but report false when opening Messages fails', async () => {
    openURLSpy.mockRejectedValue(new Error('no handler'));

    const opened = await openDesktopTextComposer('5551234567', 'hi with a link');

    expect(mockSetString).toHaveBeenCalledWith('hi with a link');
    expect(opened).toBe(false);
  });

  it('should count the open as successful even when the clipboard write is blocked', async () => {
    mockSetString.mockRejectedValue(new Error('clipboard blocked'));

    const opened = await openDesktopTextComposer('5551234567', 'hi');

    expect(openURLSpy).toHaveBeenCalledWith('sms:5551234567');
    expect(opened).toBe(true);
  });
});

describe('sendDesktopMessage', () => {
  type SendGlobal = {
    __dunbarMessagesSend?: (params: {
      handle: string;
      body: string;
    }) => Promise<{ ok?: boolean; code?: string }>;
  };
  const w = window as unknown as SendGlobal;

  afterEach(() => {
    delete w.__dunbarMessagesSend;
  });

  it('should report unsupported (never throw) when the desktop bridge is absent', async () => {
    const result = await sendDesktopMessage('5551234567', 'hi');

    expect(result).toEqual({ ok: false, code: 'unsupported' });
  });

  it('should return ok:true and pass the handle + body through when the bridge sends', async () => {
    const bridge = jest.fn().mockResolvedValue({ ok: true, via: 'imessage' });
    w.__dunbarMessagesSend = bridge;

    const result = await sendDesktopMessage('5551234567', 'hi with a link');

    expect(bridge).toHaveBeenCalledWith({ handle: '5551234567', body: 'hi with a link' });
    expect(result).toEqual({ ok: true });
  });

  it('should surface the bridge failure code so the caller can fall back', async () => {
    w.__dunbarMessagesSend = jest.fn().mockResolvedValue({ ok: false, code: 'denied' });

    const result = await sendDesktopMessage('5551234567', 'hi');

    expect(result).toEqual({ ok: false, code: 'denied' });
  });

  it('should default a code-less not-ok result to failed', async () => {
    w.__dunbarMessagesSend = jest.fn().mockResolvedValue({ ok: false });

    const result = await sendDesktopMessage('5551234567', 'hi');

    expect(result).toEqual({ ok: false, code: 'failed' });
  });

  it('should map a rejecting bridge to failed without throwing', async () => {
    w.__dunbarMessagesSend = jest.fn().mockRejectedValue(new Error('ipc blew up'));

    const result = await sendDesktopMessage('5551234567', 'hi');

    expect(result).toEqual({ ok: false, code: 'failed' });
  });
});
