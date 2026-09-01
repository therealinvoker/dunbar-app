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

/**
 * The bytes of a picked photo/video, ready to hand the desktop bridge. The sandboxed <webview> can't
 * give main a real file path, so we read the file into base64 and let main materialize a temp file.
 */
export type DesktopMessageAttachment = { base64: string; filename: string; mimeType: string };

/** The desktop preload's background-send bridge (dunbar-desktop/preload-app.js). */
type DunbarMessagesSend = (params: {
  handle: string;
  body: string;
  attachment?: DesktopMessageAttachment;
}) => Promise<{
  ok?: boolean;
  code?: string;
  via?: string;
  error?: string;
  needsAutomationPermission?: boolean;
}>;

/**
 * Result of a desktop background-send attempt. `ok:true` means macOS Messages SENT the message (and any
 * attachment) with no compose window / paste; a not-ok result carries a `code` (`'unsupported'`
 * off-desktop or when the bridge is missing, `'denied'` when the user hasn't authorized Automation
 * control of Messages, `'not-found'` for an unreadable attachment, else `'failed'`) and, for the
 * permission case, `needsAutomationPermission:true` so the caller can show the exact fix.
 */
export type DesktopMessageResult = { ok: boolean; code?: string; needsAutomationPermission?: boolean };

/** Resolve the desktop shell's Messages bridge, or `undefined` off-desktop / on an older build. */
function resolveMessagesBridge(): DunbarMessagesSend | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = (window as unknown as { __dunbarMessagesSend?: DunbarMessagesSend })
    .__dunbarMessagesSend;
  return typeof bridge === 'function' ? bridge : undefined;
}

/**
 * True when the TRUE background-send bridge is present — i.e. a send would drive macOS Messages via
 * AppleScript (the Automation-gated path), rather than falling back to the permission-free
 * clipboard+open hand-off. Callers use it to decide whether the Automation pre-permission primer is
 * even relevant: off-desktop / on an older build there's no Apple Events prompt to prime for.
 */
export function isDesktopMessagesSendAvailable(): boolean {
  return resolveMessagesBridge() !== undefined;
}

/**
 * Read a picked attachment (a `blob:`/`file:` uri inside the desktop <webview>) into the base64 payload
 * the bridge forwards to main. Resolves `null` on any read failure so the caller can fail honestly
 * rather than silently sending text without the file the user attached.
 */
async function readAttachmentForBridge(
  attachment: { uri: string; filename: string; mimeType: string },
): Promise<DesktopMessageAttachment | null> {
  try {
    const resp = await fetch(attachment.uri);
    const buffer = await resp.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    const base64 =
      typeof btoa === 'function'
        ? btoa(binary)
        : // eslint-disable-next-line no-undef -- Buffer exists in the RN/node runtime; btoa is the web path
          Buffer.from(bytes).toString('base64');
    if (!base64) return null;
    return { base64, filename: attachment.filename, mimeType: attachment.mimeType };
  } catch {
    return null;
  }
}

/**
 * TRUE background send through macOS Messages via the desktop shell's `__dunbarMessagesSend` bridge —
 * the message is SENT with no compose window and no paste, optionally carrying a photo/video attachment
 * (desktop only; the <webview>'s bytes are read here and materialized to a temp file in main). Used by
 * the Info Assistant's request-info path (body only) and the single-friend "Messages" compose (body +
 * optional attachment), AFTER the human confirms at Preview.
 *
 * NEVER throws: when the bridge is absent (standalone web / native / an older desktop build) it resolves
 * `{ ok:false, code:'unsupported' }`; a bridge error resolves `{ ok:false, code:'failed' }`; and when an
 * attachment was given but its bytes can't be read it resolves `{ ok:false, code:'failed' }` WITHOUT
 * sending, so the user is never told a file was sent that wasn't. On a permission denial it resolves
 * `{ ok:false, code:'denied', needsAutomationPermission:true }`.
 */
export async function sendDesktopMessage(
  handle: string,
  body: string,
  attachment?: { uri: string; filename: string; mimeType: string } | null,
): Promise<DesktopMessageResult> {
  const bridge = resolveMessagesBridge();
  if (!bridge) return { ok: false, code: 'unsupported' };
  try {
    let payload: DesktopMessageAttachment | undefined;
    if (attachment) {
      const read = await readAttachmentForBridge(attachment);
      // The user attached a file — refuse to "send" if we couldn't read it, rather than quietly
      // dropping it and reporting success.
      if (!read) return { ok: false, code: 'failed' };
      payload = read;
    }
    const res = await (payload ? bridge({ handle, body, attachment: payload }) : bridge({ handle, body }));
    if (res && res.ok) return { ok: true };
    const code = res && typeof res.code === 'string' ? res.code : 'failed';
    return { ok: false, code, needsAutomationPermission: !!(res && res.needsAutomationPermission) };
  } catch {
    return { ok: false, code: 'failed' };
  }
}
