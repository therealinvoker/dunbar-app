import { Platform } from 'react-native';

/**
 * Result values `expo-sms`'s composer resolves with, plus `'error'` — the
 * sentinel our callers map a rejected `sendSMSAsync` to (so a composer that
 * failed to OPEN is distinguishable from one the user returned from).
 */
export type SmsComposerResult = 'sent' | 'cancelled' | 'unknown' | 'error';

/**
 * Whether an SMS composer result should log a touchpoint.
 *
 * iOS reports the outcome faithfully ('sent' / 'cancelled'), so only a real
 * Send counts. Android's messaging intent CANNOT report an outcome — expo-sms
 * resolves 'unknown' unconditionally when the app resumes — so requiring
 * 'sent' would mean no text ever logs there and the compose sheet never
 * dismisses. On Android, returning from the composer is treated as presumed
 * sent; 'error' (composer never opened) still never counts.
 */
export function smsResultCountsAsSent(
  result: SmsComposerResult,
  platform: typeof Platform.OS = Platform.OS,
): boolean {
  if (platform === 'android') return result === 'sent' || result === 'unknown';
  return result === 'sent';
}

/**
 * expo-sms attachments only work on iOS: on Android the module puts a raw
 * `file://` uri into EXTRA_STREAM with no FileProvider wrapping, which throws
 * `FileUriExposedException` on every modern target SDK (and the SMS app could
 * not read our private document dir anyway). Mail attachments are unaffected —
 * expo-mail-composer wraps files in its own FileProvider.
 */
export const SMS_ATTACHMENTS_SUPPORTED = Platform.OS === 'ios';
