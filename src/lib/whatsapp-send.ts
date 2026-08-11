/**
 * App-side wrapper for the desktop shell's "aggressive prefill" WhatsApp auto-SEND bridge
 * (`window.__dunbarWhatsappSend`, installed by dunbar-desktop/preload-app.js →
 * ipcMain 'whatsapp-send' → dunbar-desktop/lib/whatsappSend.js).
 *
 * The bridge opens `whatsapp://send?phone=…&text=…` so the draft lands in the composer and, when the
 * macOS Accessibility grant allows it, presses Return via System Events so the message SENDS. It always
 * resolves (never rejects) with one of:
 *   - { ok:true,  status:'sent' }
 *   - { ok:true,  status:'prefilled-only', reason, needsAccessibilityPermission? }
 *   - { ok:false, status:'failed', code, error }
 *
 * This module mirrors {@link sendDesktopMessage} in `desktop-text.ts`: it FEATURE-DETECTS the bridge on
 * `window` (so a plain browser / native / an older desktop build degrades cleanly), normalizes the raw
 * result into a typed {@link WhatsappAutoSendResult}, and NEVER throws — adding a synthetic
 * `{ ok:false, status:'unsupported' }` when the bridge is absent so callers can fall back to the plain
 * `openText` WhatsApp prefill hand-off.
 */

/** Typed result of an aggressive-prefill WhatsApp send attempt (bridge shape + a synthetic `unsupported`). */
export type WhatsappAutoSendResult =
  | { ok: true; status: 'sent' }
  | { ok: true; status: 'prefilled-only'; reason?: string; needsAccessibilityPermission?: boolean }
  | { ok: false; status: 'failed'; code?: string; error?: string }
  | { ok: false; status: 'unsupported' };

/** The desktop shell's WhatsApp send bridge (dunbar-desktop/preload-app.js). Returns the raw result. */
type DunbarWhatsappSend = (params: { phone: string; body: string }) => Promise<unknown>;

/** Resolve the desktop shell's WhatsApp bridge, or `undefined` off-desktop / on an older build. */
function resolveWhatsappBridge(): DunbarWhatsappSend | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = (window as unknown as { __dunbarWhatsappSend?: DunbarWhatsappSend })
    .__dunbarWhatsappSend;
  return typeof bridge === 'function' ? bridge : undefined;
}

/**
 * True ONLY when the desktop shell exposes the aggressive-prefill WhatsApp bridge — the SAME feature-
 * detection pattern the Messages bridge uses (see `desktop-text.ts`). Callers guard on this to decide
 * between the auto-send bridge and the existing `openText` WhatsApp prefill deep link.
 */
export function isWhatsappAutoSendAvailable(): boolean {
  return resolveWhatsappBridge() !== undefined;
}

/**
 * PURE: coerce the bridge's raw (untrusted) result into a typed {@link WhatsappAutoSendResult}. Anything
 * that isn't a recognized `sent` / `prefilled-only` shape is treated as `failed` so a malformed or
 * partial payload degrades to the prefill fallback rather than being mistaken for a real send.
 */
export function normalizeWhatsappResult(raw: unknown): WhatsappAutoSendResult {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (r.ok === true && r.status === 'sent') return { ok: true, status: 'sent' };
  if (r.ok === true && r.status === 'prefilled-only') {
    return {
      ok: true,
      status: 'prefilled-only',
      reason: typeof r.reason === 'string' ? r.reason : undefined,
      needsAccessibilityPermission: r.needsAccessibilityPermission === true,
    };
  }
  return {
    ok: false,
    status: 'failed',
    code: typeof r.code === 'string' ? r.code : 'failed',
    error: typeof r.error === 'string' ? r.error : undefined,
  };
}

/**
 * Call the aggressive-prefill WhatsApp auto-send bridge. NEVER throws: resolves
 * `{ ok:false, status:'unsupported' }` when the bridge is absent (plain web / native / older build) and
 * `{ ok:false, status:'failed' }` if the bridge itself throws, so the caller can always fall back to the
 * plain `openText` WhatsApp prefill. The phone is passed as-is (the desktop side canonicalizes to
 * digits, mirroring `whatsappDigits`).
 */
export async function sendWhatsappAuto(phone: string, body: string): Promise<WhatsappAutoSendResult> {
  const bridge = resolveWhatsappBridge();
  if (!bridge) return { ok: false, status: 'unsupported' };
  try {
    const raw = await bridge({ phone, body });
    return normalizeWhatsappResult(raw);
  } catch (err) {
    return { ok: false, status: 'failed', code: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}
