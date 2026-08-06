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
 *
 * This governs the iOS expo-sms attachment leg ONLY. Do not widen it for
 * desktop: the desktop text channel delivers attachments through a different
 * path (the macOS Messages AppleScript bridge — see
 * {@link isDesktopMessagesAttachAvailable}), and other call sites (Message-all,
 * the AttachmentField default) rely on this staying iOS-only.
 */
export const SMS_ATTACHMENTS_SUPPORTED = Platform.OS === 'ios';

/**
 * Whether the desktop shell exposes a Messages bridge that can carry a FILE
 * attachment (not just a body). The desktop preload installs
 * `window.__dunbarMessagesSend` on every recent build, but only a build that can
 * materialize + send an attachment also sets `window.__dunbarMessagesCanAttach`
 * (see dunbar-desktop/preload-app.js). We require BOTH, so an older desktop that
 * only forwards `{ handle, body }` reads as not-capable and the app keeps the
 * text-channel attach control hidden rather than faking a capability that would
 * silently drop the file. Read at call time (not import) so it reflects the live
 * shell — the flag is injected by the shell before the app bundle runs.
 */
export function isDesktopMessagesAttachAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    __dunbarMessagesSend?: unknown;
    __dunbarMessagesCanAttach?: unknown;
  };
  return typeof w.__dunbarMessagesSend === 'function' && w.__dunbarMessagesCanAttach === true;
}

/**
 * Whether the single-friend text channel can actually DELIVER a photo/video
 * attachment on this platform: iOS carries it through the expo-sms Messages
 * sheet, and desktop web carries it through the macOS Messages AppleScript
 * bridge when the shell reports it capable. Everything else (Android, standalone
 * web, an older desktop build) can't, so the compose screen hides the attach
 * control there. `Platform.OS` is read at call time so a desktop-web render is
 * gated on the live bridge rather than the import-time platform.
 */
export function textAttachmentsSupported(): boolean {
  return Platform.OS === 'ios' || isDesktopMessagesAttachAvailable();
}
