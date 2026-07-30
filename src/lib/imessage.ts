/**
 * PURE: build the deep link that opens the Messages conversation for a `handle`.
 * iMessage addresses a conversation by EITHER a phone number OR an email — the
 * same fact the conversation-row 1:1 deep link relies on — so a phone-less
 * friend whose only identity is an email still opens their exact Messages thread
 * via `imessage:<email>`. `imessage:` is allow-listed in the desktop preload, so
 * on desktop web this forwards to macOS Messages exactly like the conversation
 * row. The caller passes an already-cleaned handle; we don't mutate it (so a
 * pretty-printed number like `+1 (555) 123-4567` is handed to Messages verbatim,
 * matching the conversation section).
 */
export function buildImessageUrl(handle: string): string {
  return `imessage:${handle}`;
}
