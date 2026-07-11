import { smsResultCountsAsSent } from '@/lib/composer-result';

describe('smsResultCountsAsSent', () => {
  it('iOS: only a real Send counts', () => {
    expect(smsResultCountsAsSent('sent', 'ios')).toBe(true);
    expect(smsResultCountsAsSent('cancelled', 'ios')).toBe(false);
    expect(smsResultCountsAsSent('unknown', 'ios')).toBe(false);
    expect(smsResultCountsAsSent('error', 'ios')).toBe(false);
  });

  it("Android: returning from the composer ('unknown') is presumed sent", () => {
    expect(smsResultCountsAsSent('unknown', 'android')).toBe(true);
    expect(smsResultCountsAsSent('sent', 'android')).toBe(true);
  });

  it('Android: cancel and composer-failed-to-open never count', () => {
    expect(smsResultCountsAsSent('cancelled', 'android')).toBe(false);
    expect(smsResultCountsAsSent('error', 'android')).toBe(false);
  });
});
