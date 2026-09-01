import type { DesktopMessageResult } from '@/lib/desktop-text';
import type { TextChannel } from '@/lib/text-client';
import type { WhatsappAutoSendResult } from '@/lib/whatsapp-send';

/**
 * PURE send-path decision + orchestration for the Today stream's inline quick-reply. This mirrors how
 * `build-stream.ts` is the pure ordering layer for the stream: ALL of the "which app do we send through,
 * and how do we degrade" logic lives here (no React, no `window`, no data fetching — every side effect is
 * an INJECTED dependency), so the contract is unit-testable in isolation and the row component is left to
 * source the inputs (channel resolution, the desktop bridges) and reflect the outcome.
 *
 * The row reuses the SAME channel resolution the desktop compose bar uses
 * (`resolveTextChannelWithDefault` + the friend's phone / `preferredTextChannel`); the caller passes the
 * resolved channel and viability in, and this module maps it to a concrete send PATH, then executes it —
 * preferring the aggressive WhatsApp auto-send bridge and degrading to the plain `openText` prefill when
 * that isn't possible (see {@link runQuickReplySend}).
 */

/**
 * The concrete send route for a quick reply:
 *  - `whatsapp-auto`    → the aggressive-prefill auto-SEND bridge (desktop, bridge present).
 *  - `whatsapp-prefill` → the plain `whatsapp://send?…&text=` prefill deep link (no bridge / off-desktop).
 *  - `messages`         → macOS Messages: true background send, else copy-and-open (exactly like the
 *                         desktop compose bar).
 *  - `none`             → nothing is addressable (no phone digits AND no Messages handle); no reply.
 */
export type QuickReplySendPath = 'whatsapp-auto' | 'whatsapp-prefill' | 'messages' | 'none';

/**
 * PURE: map a resolved text channel + viability to a concrete {@link QuickReplySendPath}. Mirrors the
 * desktop compose bar's `targetChannel` precedence (WhatsApp only when viable; default to Messages
 * otherwise; and if the resolved channel isn't viable, fall to whichever channel is), then splits the
 * WhatsApp branch by whether the aggressive auto-send bridge is present.
 *
 * @param resolvedChannel the per-friend/global resolution from `resolveTextChannelWithDefault` (may be
 *   `null` when the global default is "ask"/unset).
 * @param messagesViable whether there's a Messages handle to address (phone or email).
 * @param whatsappViable whether there are phone digits to address a WhatsApp chat.
 * @param whatsappAutoSendAvailable whether the desktop aggressive-prefill bridge is present.
 */
export function resolveQuickReplySendPath(input: {
  resolvedChannel: TextChannel | null;
  messagesViable: boolean;
  whatsappViable: boolean;
  whatsappAutoSendAvailable: boolean;
}): QuickReplySendPath {
  const { resolvedChannel, messagesViable, whatsappViable, whatsappAutoSendAvailable } = input;
  const pick: TextChannel | null =
    resolvedChannel === 'whatsapp' && whatsappViable
      ? 'whatsapp'
      : resolvedChannel === 'messages' && messagesViable
        ? 'messages'
        : whatsappViable && !messagesViable
          ? 'whatsapp'
          : messagesViable
            ? 'messages'
            : whatsappViable
              ? 'whatsapp'
              : null;

  if (pick === 'whatsapp') return whatsappAutoSendAvailable ? 'whatsapp-auto' : 'whatsapp-prefill';
  if (pick === 'messages') return 'messages';
  return 'none';
}

/**
 * The outcome of a quick-reply send, shaped for the UI:
 *  - `sent`               → a confirmed background send (Messages direct, or WhatsApp auto-send). Clear.
 *  - `whatsapp-prefilled` → the draft LANDED in WhatsApp's composer (the bridge's prefill-only path or the
 *                           plain `openText` deep link); the user taps send. Clear the input.
 *  - `messages-prefilled` → Messages was opened with the body copied for the user to paste. KEEP the input.
 *  - `error`              → nothing usable happened; keep the input and surface `message`.
 */
export type QuickReplyOutcome =
  | { status: 'sent' }
  | { status: 'whatsapp-prefilled'; needsAccessibilityPermission?: boolean }
  | { status: 'messages-prefilled'; needsAutomationPermission?: boolean }
  | { status: 'error'; message: string };

/** Injected side effects — the SAME send primitives the desktop compose bar uses. */
export type QuickReplyDeps = {
  /** Aggressive-prefill WhatsApp auto-send bridge (`sendWhatsappAuto`). */
  sendWhatsappAuto: (phone: string, body: string) => Promise<WhatsappAutoSendResult>;
  /** Plain WhatsApp prefill deep link (`openText('whatsapp', …)`), the auto-send fallback. */
  openWhatsAppPrefill: (phone: string, body: string) => Promise<boolean>;
  /** macOS Messages TRUE background send (`sendDesktopMessage`). */
  sendMessage: (handle: string, body: string) => Promise<DesktopMessageResult>;
  /** Messages copy-and-open prefill fallback (`openDesktopTextComposer`). */
  openComposer: (handle: string, body: string) => Promise<boolean>;
};

/** Degrade to the plain WhatsApp prefill deep link, mapping the open result to an outcome. */
async function whatsappPrefill(
  deps: QuickReplyDeps,
  phone: string,
  body: string,
): Promise<QuickReplyOutcome> {
  const opened = await deps.openWhatsAppPrefill(phone, body);
  return opened
    ? { status: 'whatsapp-prefilled' }
    : { status: 'error', message: "Couldn't open WhatsApp. Try again." };
}

/**
 * Execute a quick reply along the chosen {@link QuickReplySendPath}. NEVER throws out of the happy path
 * (dependency errors surface as an `error` outcome via the caller's try/catch). Decision tree:
 *
 *  • `whatsapp-auto` → call the aggressive-prefill bridge:
 *      - `{ ok:true, status:'sent' }`            → `sent`.
 *      - `{ ok:true, status:'prefilled-only' }`  → `whatsapp-prefilled` (the draft ALREADY landed in the
 *        composer — do NOT re-open; carry `needsAccessibilityPermission` so the caller can offer the
 *        one-time grant hint).
 *      - `failed` / `unsupported`                → degrade to the plain `openText` WhatsApp prefill.
 *  • `whatsapp-prefill` → the plain `openText` WhatsApp prefill deep link.
 *  • `messages` → true background send; on a denied/unsupported result fall back to copy-and-open
 *    (KEEPING the text), flagging `needsAutomationPermission` for the permission case — exactly like the
 *    desktop compose bar.
 *  • `none` → an `error` outcome (the caller should not offer the reply at all in this case).
 */
export async function runQuickReplySend(
  params: { path: QuickReplySendPath; handle: string; phone: string; body: string },
  deps: QuickReplyDeps,
): Promise<QuickReplyOutcome> {
  const { path, handle, phone, body } = params;

  if (path === 'none') {
    return { status: 'error', message: "There's no way to send this message." };
  }

  if (path === 'whatsapp-auto') {
    const res = await deps.sendWhatsappAuto(phone, body);
    if (res.ok && res.status === 'sent') return { status: 'sent' };
    if (res.ok && res.status === 'prefilled-only') {
      // The bridge already opened WhatsApp with the draft (open location ran before any keystroke), so
      // this IS the prefill fallback realized in-bridge — treat it as launched, never re-open.
      return {
        status: 'whatsapp-prefilled',
        needsAccessibilityPermission: res.needsAccessibilityPermission,
      };
    }
    // failed / unsupported → nothing landed; degrade to the plain prefill deep link.
    return whatsappPrefill(deps, phone, body);
  }

  if (path === 'whatsapp-prefill') {
    return whatsappPrefill(deps, phone, body);
  }

  // messages
  const res = await deps.sendMessage(handle, body);
  if (res.ok) return { status: 'sent' };
  const opened = await deps.openComposer(handle, body);
  if (opened) {
    return {
      status: 'messages-prefilled',
      needsAutomationPermission: !!res.needsAutomationPermission || res.code === 'denied',
    };
  }
  return { status: 'error', message: "Couldn't open Messages. Try again." };
}
