/// <reference types="jest" />
import { Linking } from 'react-native';

import {
  buildWaMeUrl,
  buildWhatsAppUrl,
  DEFAULT_TEXT_CHANNEL_SETTING_KEY,
  displayTextChannel,
  getDefaultTextChannelSync,
  lastTextMediumFromTouchpoints,
  openText,
  parseDefaultTextChannel,
  resolveTextChannelWithDefault,
  setDefaultTextChannel,
  whatsappDigits,
} from './text-client';

// text-client now reads/writes the global default via the repository + store;
// stub both so the pure helpers stay isolated from the SQLite-backed db.
const mockGetSettingSync = jest.fn();
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string) => mockGetSettingSync(key),
  setSetting: (key: string, value: string) => mockSetSetting(key, value),
}));

const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: () => mockBumpVersion(),
}));

describe('text-client', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSettingSync.mockReset().mockReturnValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockBumpVersion.mockReset();
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  });

  describe('whatsappDigits', () => {
    it('should keep the country code (E.164) rather than dropping to the last 10', () => {
      const digits = whatsappDigits('+1 (604) 626-7072');

      expect(digits).toBe('16046267072');
    });

    it('should infer the NANP country code for a bare 10-digit number', () => {
      const digits = whatsappDigits('5551234567');

      expect(digits).toBe('15551234567');
    });
  });

  describe('buildWhatsAppUrl', () => {
    it('should build a scheme deep link with an encoded body', () => {
      const url = buildWhatsAppUrl('+16046267072', 'Hi there!');

      expect(url).toBe('whatsapp://send?phone=16046267072&text=Hi%20there!');
    });

    it('should omit the text param when no body is given', () => {
      const url = buildWhatsAppUrl('+16046267072');

      expect(url).toBe('whatsapp://send?phone=16046267072');
    });
  });

  describe('buildWaMeUrl', () => {
    it('should build the wa.me fallback with an encoded body', () => {
      const url = buildWaMeUrl('+16046267072', 'Hi there!');

      expect(url).toBe('https://wa.me/16046267072?text=Hi%20there!');
    });
  });

  describe('openText', () => {
    it('should open the sms: URL for the messages channel', async () => {
      const launched = await openText('messages', '5551234567');

      expect(Linking.openURL).toHaveBeenCalledWith('sms:5551234567');
      expect(launched).toBe(true);
    });

    it('should prefill the sms body when one is given', async () => {
      await openText('messages', '5551234567', 'Hello');

      const [url] = (Linking.openURL as jest.Mock).mock.calls[0];

      expect(url).toContain('sms:5551234567');
      expect(url).toContain('body=Hello');
    });

    it('should open the whatsapp scheme for the whatsapp channel', async () => {
      const launched = await openText('whatsapp', '+16046267072', 'Hey');

      expect(Linking.openURL).toHaveBeenCalledWith(
        'whatsapp://send?phone=16046267072&text=Hey',
      );
      expect(launched).toBe(true);
    });

    it('should fall back to wa.me when the whatsapp scheme is rejected', async () => {
      (Linking.openURL as jest.Mock)
        .mockRejectedValueOnce(new Error('no handler'))
        .mockResolvedValueOnce(undefined as never);

      const launched = await openText('whatsapp', '+16046267072', 'Hey');

      const secondCall = (Linking.openURL as jest.Mock).mock.calls[1][0];

      expect(secondCall).toBe('https://wa.me/16046267072?text=Hey');
      expect(launched).toBe(true);
    });

    it('should report not launched when both whatsapp attempts reject', async () => {
      (Linking.openURL as jest.Mock).mockRejectedValue(new Error('no handler'));

      const launched = await openText('whatsapp', '+16046267072');

      expect(launched).toBe(false);
    });
  });

  describe('parseDefaultTextChannel', () => {
    it('should accept the three valid defaults', () => {
      const messages = parseDefaultTextChannel('messages');
      const whatsapp = parseDefaultTextChannel('whatsapp');
      const ask = parseDefaultTextChannel('ask');

      expect(messages).toBe('messages');
      expect(whatsapp).toBe('whatsapp');
      expect(ask).toBe('ask');
    });

    it('should reject unknown, empty, or nullish values', () => {
      const unknown = parseDefaultTextChannel('signal');
      const empty = parseDefaultTextChannel('');
      const nullish = parseDefaultTextChannel(null);
      const missing = parseDefaultTextChannel(undefined);

      expect(unknown).toBeUndefined();
      expect(empty).toBeUndefined();
      expect(nullish).toBeUndefined();
      expect(missing).toBeUndefined();
    });
  });

  describe('resolveTextChannelWithDefault (precedence matrix)', () => {
    const withPhone = { phone: '5551234567' as string | undefined, preferredTextChannel: undefined };

    it('should let the per-friend override WIN over the global default', () => {
      const overWhatsapp = resolveTextChannelWithDefault(
        { phone: '5551234567', preferredTextChannel: 'whatsapp' },
        'messages',
      );
      const overMessages = resolveTextChannelWithDefault(
        { phone: '5551234567', preferredTextChannel: 'messages' },
        'whatsapp',
      );

      expect(overWhatsapp).toBe('whatsapp');
      expect(overMessages).toBe('messages');
    });

    it('should apply the global default when there is no per-friend override', () => {
      const toWhatsapp = resolveTextChannelWithDefault(withPhone, 'whatsapp');
      const toMessages = resolveTextChannelWithDefault(withPhone, 'messages');

      expect(toWhatsapp).toBe('whatsapp');
      expect(toMessages).toBe('messages');
    });

    it('should return null (open the picker) for an "ask" or unset global default', () => {
      const ask = resolveTextChannelWithDefault(withPhone, 'ask');
      const unset = resolveTextChannelWithDefault(withPhone, undefined);

      expect(ask).toBeNull();
      expect(unset).toBeNull();
    });

    it('should resolve a phone-less friend to Messages regardless of the default or override', () => {
      const noPhoneAskDefault = resolveTextChannelWithDefault({ phone: undefined }, 'ask');
      const noPhoneWhatsappDefault = resolveTextChannelWithDefault(
        { phone: undefined, preferredTextChannel: 'whatsapp' },
        'whatsapp',
      );

      expect(noPhoneAskDefault).toBe('messages');
      expect(noPhoneWhatsappDefault).toBe('messages');
    });

    it('should resolve a null/undefined person to Messages', () => {
      const nullPerson = resolveTextChannelWithDefault(null, 'whatsapp');
      const undefPerson = resolveTextChannelWithDefault(undefined, 'ask');

      expect(nullPerson).toBe('messages');
      expect(undefPerson).toBe('messages');
    });

    it('should let the last text medium beat the global default', () => {
      // We last talked on WhatsApp, but the global default is Messages: the
      // concrete last medium wins.
      const lastWhatsapp = resolveTextChannelWithDefault(withPhone, 'messages', 'whatsapp');
      // …and vice-versa.
      const lastMessages = resolveTextChannelWithDefault(withPhone, 'whatsapp', 'messages');

      expect(lastWhatsapp).toBe('whatsapp');
      expect(lastMessages).toBe('messages');
    });

    it('should still let a per-friend override WIN over the last text medium', () => {
      const resolved = resolveTextChannelWithDefault(
        { phone: '5551234567', preferredTextChannel: 'messages' },
        'whatsapp',
        'whatsapp',
      );

      expect(resolved).toBe('messages');
    });

    it('should fall back to the global default when there is no last medium', () => {
      const resolved = resolveTextChannelWithDefault(withPhone, 'whatsapp', undefined);

      expect(resolved).toBe('whatsapp');
    });
  });

  describe('lastTextMediumFromTouchpoints', () => {
    it('should return the medium of the most recent text touchpoint (smallest daysAgo)', () => {
      const medium = lastTextMediumFromTouchpoints([
        { channel: 'imessage', daysAgo: 40 },
        { channel: 'whatsapp', daysAgo: 3 },
        { channel: 'imessage', daysAgo: 12 },
      ]);

      expect(medium).toBe('whatsapp');
    });

    it('should map the miner + manual channel synonyms to a text medium', () => {
      expect(lastTextMediumFromTouchpoints([{ channel: 'imessage', daysAgo: 1 }])).toBe('messages');
      expect(lastTextMediumFromTouchpoints([{ channel: 'sms', daysAgo: 1 }])).toBe('messages');
      expect(lastTextMediumFromTouchpoints([{ channel: 'text', daysAgo: 1 }])).toBe('messages');
      expect(lastTextMediumFromTouchpoints([{ channel: 'whatsapp', daysAgo: 1 }])).toBe('whatsapp');
    });

    it('should ignore non-text channels (call / email / linkedin) and empty input', () => {
      const nonText = lastTextMediumFromTouchpoints([
        { channel: 'phone', daysAgo: 1 },
        { channel: 'email', daysAgo: 2 },
        { channel: 'linkedin', daysAgo: 3 },
        { channel: undefined, daysAgo: 4 },
      ]);

      expect(nonText).toBeUndefined();
      expect(lastTextMediumFromTouchpoints([])).toBeUndefined();
      expect(lastTextMediumFromTouchpoints(undefined)).toBeUndefined();
    });
  });

  describe('displayTextChannel (glyph)', () => {
    const withPhone = { phone: '5551234567' };

    it('should show the per-friend override first', () => {
      const shown = displayTextChannel(
        { phone: '5551234567', preferredTextChannel: 'whatsapp' },
        'messages',
        'messages',
      );

      expect(shown).toBe('whatsapp');
    });

    it('should show the last text medium over the global default', () => {
      const shown = displayTextChannel(withPhone, 'whatsapp', 'messages');

      expect(shown).toBe('whatsapp');
    });

    it('should show the global default when nothing else is decided', () => {
      const shown = displayTextChannel(withPhone, undefined, 'whatsapp');

      expect(shown).toBe('whatsapp');
    });

    it('should show NO glyph when nothing is decided (ask / unset, no history)', () => {
      expect(displayTextChannel(withPhone, undefined, 'ask')).toBeUndefined();
      expect(displayTextChannel(withPhone, undefined, undefined)).toBeUndefined();
    });

    it('should collapse a shown glyph to Messages for a phone-less friend', () => {
      // WhatsApp needs a number, so even a WhatsApp global default shows Messages.
      const shown = displayTextChannel({ phone: undefined }, undefined, 'whatsapp');

      expect(shown).toBe('messages');
    });
  });

  describe('global default storage', () => {
    it('should read the stored default synchronously, narrowing invalid values', () => {
      mockGetSettingSync.mockReturnValueOnce('whatsapp');
      mockGetSettingSync.mockReturnValueOnce('junk');

      const valid = getDefaultTextChannelSync();
      const invalid = getDefaultTextChannelSync();

      expect(mockGetSettingSync).toHaveBeenCalledWith(DEFAULT_TEXT_CHANNEL_SETTING_KEY);
      expect(valid).toBe('whatsapp');
      expect(invalid).toBeUndefined();
    });

    it('should persist the chosen default and nudge reactive readers', async () => {
      await setDefaultTextChannel('ask');

      expect(mockSetSetting).toHaveBeenCalledWith(DEFAULT_TEXT_CHANNEL_SETTING_KEY, 'ask');
      expect(mockBumpVersion).toHaveBeenCalledTimes(1);
    });
  });
});
