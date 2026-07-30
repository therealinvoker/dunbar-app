/// <reference types="jest" />
import { Linking } from 'react-native';

import { buildWaMeUrl, buildWhatsAppUrl, openText, whatsappDigits } from './text-client';

describe('text-client', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
});
