import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';

import { buildImessageUrl } from '@/lib/imessage';

/**
 * PURE: build the `sms:` deep link that opens the macOS Messages conversation for
 * a phone number (or handle). The desktop preload (dunbar-desktop/preload-app.js)
 * allow-lists the `sms:` scheme and forwards it to `shell.openExternal`, which
 * launches macOS Messages — the same hand-off the "Text" action uses. The caller
 * passes an already-cleaned handle; we don't mutate it.
 */
export function buildSmsUrl(handle: string): string {
  return `sms:${handle}`;
}

/**
 * PURE: pick the right Messages deep link for a `handle`. A phone number opens via
 * `sms:` (the standard hand-off); an EMAIL handle opens via `imessage:<email>`,
 * because macOS routes `sms:<email>` poorly but resolves an email as an iMessage
 * participant (the same scheme the conversation row + reach-out email fallback
 * use). The preload allow-lists BOTH schemes, so either forwards to Messages. We
 * treat any handle containing `@` as an email.
 */
export function buildDesktopMessagesUrl(handle: string): string {
  return handle.includes('@') ? buildImessageUrl(handle) : buildSmsUrl(handle);
}

/**
 * Desktop-shell text hand-off for the Information Assistant.
 *
 * WHY NOT a prefilled `sms:…&body=`: macOS Messages IGNORES the body parameter on
 * `sms:`/`imessage:` URLs — Apple only honors `&body=` on iOS. There's also no
 * AppleScript/compose bridge in the desktop main process (it only routes URL
 * schemes through `shell.openExternal`). So on desktop we COPY the composed
 * message (which carries the private friend-update link) to the clipboard and
 * OPEN the Messages conversation addressed to the friend; the user pastes to
 * send. This needs no preload/main change — it rides the existing scheme
 * forwarding + `expo-clipboard` (already used for desktop "Copy link" flows).
 *
 * Returns `true` when the Messages conversation opened. The launched deep link
 * can't confirm a real send, so callers treat a successful OPEN as sent — the
 * same convention the email path uses for its `'opened'` outcome. Copying is
 * best-effort: an open still counts even if the clipboard write is blocked.
 */
export async function openDesktopTextComposer(handle: string, body: string): Promise<boolean> {
  await Clipboard.setStringAsync(body).catch(() => {});
  return Linking.openURL(buildDesktopMessagesUrl(handle))
    .then(() => true)
    .catch(() => false);
}

/** The desktop preload's background-send bridge (dunbar-desktop/preload-app.js). */
type DunbarMessagesSend = (params: {
  handle: string;
  body: string;
}) => Promise<{ ok?: boolean; code?: string; via?: string; error?: string }>;

/**
 * Result of a desktop background-send attempt. `ok:true` means macOS Messages SENT the message with no
 * compose window / paste; a not-ok result carries a `code` (`'unsupported'` off-desktop or when the
 * bridge is missing, `'denied'` when the user hasn't authorized Automation control of Messages, else
 * `'failed'`) so the caller can fall back to {@link openDesktopTextComposer}.
 */
export type DesktopMessageResult = { ok: boolean; code?: string };

/**
 * TRUE background send through macOS Messages via the desktop shell's `__dunbarMessagesSend` bridge —
 * the message (carrying the private friend-update link) is SENT with no compose window and no paste.
 * Used ONLY by the Info Assistant's desktop Apple-Messages request-info path, AFTER the human confirms
 * at Preview; the caller falls back to {@link openDesktopTextComposer} (clipboard + open) on any not-ok.
 *
 * NEVER throws: when the bridge is absent (standalone web / native / an older desktop build) it resolves
 * `{ ok:false, code:'unsupported' }`, and any bridge error resolves `{ ok:false, code:'failed' }`, so
 * the caller degrades cleanly to today's clipboard+open behavior.
 */
export async function sendDesktopMessage(handle: string, body: string): Promise<DesktopMessageResult> {
  const bridge =
    typeof window !== 'undefined'
      ? (window as unknown as { __dunbarMessagesSend?: DunbarMessagesSend }).__dunbarMessagesSend
      : undefined;
  if (typeof bridge !== 'function') return { ok: false, code: 'unsupported' };
  try {
    const res = await bridge({ handle, body });
    if (res && res.ok) return { ok: true };
    return { ok: false, code: res && typeof res.code === 'string' ? res.code : 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  }
}
