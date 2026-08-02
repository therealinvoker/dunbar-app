/// <reference types="jest" />
import { Linking } from 'react-native';

import { buildSmsUrl, openDesktopTextComposer } from './desktop-text';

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

describe('openDesktopTextComposer', () => {
  it('should copy the body and open the Messages conversation, returning true on a successful open', async () => {
    const opened = await openDesktopTextComposer('5551234567', 'hi with a link');

    expect(mockSetString).toHaveBeenCalledWith('hi with a link');
    expect(openURLSpy).toHaveBeenCalledWith('sms:5551234567');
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
