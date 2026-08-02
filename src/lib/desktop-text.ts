import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';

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
  return Linking.openURL(buildSmsUrl(handle))
    .then(() => true)
    .catch(() => false);
}
