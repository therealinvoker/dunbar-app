/**
 * Capability detection for the "Request updated information" flow.
 *
 * Two request paths exist (see the info-request design):
 *  - Path 1 (link): always available — the friend fills a secure web form.
 *  - Path 2 (text-back): the friend can just TEXT their answer and the desktop
 *    Assistant reads the reply from Messages and auto-imports it. This needs the
 *    Electron desktop shell, Full Disk Access (to read chat.db), AND an on-device
 *    LLM provider — so it's inherently Mac-only.
 *
 * The desktop shell exposes these capabilities to the embedded app-view via
 * `window.__dunbarCapabilities` (installed in `dunbar-desktop/preload-app.js`,
 * backed by the `app-capabilities` IPC). Off-desktop (mobile / plain browser)
 * the bridge is absent, so this module reports link-only — the app then never
 * offers Path 2 and degrades cleanly.
 */

import { Platform } from 'react-native';

import { isDesktopShell } from '@/lib/desktop-shell';

/**
 * Settings key: suppresses the link-vs-text-back explainer once the user checks
 * "Don't ask again". Persisted in the SYNCED settings table (via
 * `getSetting`/`setSetting`), exactly like `ASSISTANT_INTRO_FLAG_KEY`, so the
 * choice follows the user across devices. A cleared value ('0'/unset) re-arms
 * it.
 *
 * The stored VALUE doubles as the remembered default: 'link' or 'textback' when
 * the user dismissed with a specific choice, so future requests skip the
 * explainer AND reuse the remembered path. The legacy `'1'` (an older dismiss
 * with no explicit choice) still counts as dismissed but carries no remembered
 * path — the caller then falls back to the best path the shell supports.
 */
export const TEXT_BACK_EXPLAINER_DISMISSED_KEY = 'info_request_textback_explainer_dismissed';

/** The two request paths the explainer lets the user choose between. */
export type InfoRequestChoice = 'link' | 'textback';

/**
 * Whether the explainer should still show, given the raw stored flag. Any
 * remembered choice ('link'/'textback') — or the legacy `'1'` — counts as
 * dismissed; unset or `'0'` re-arms it.
 */
export function isTextBackExplainerDismissed(flag: string | undefined): boolean {
  return flag === 'link' || flag === 'textback' || flag === '1';
}

/**
 * The path the user remembered when they dismissed the explainer, or `null`
 * when there's no explicit remembered choice (unset, `'0'`, or the legacy
 * `'1'`). Callers use this to reuse the remembered path once dismissed.
 */
export function rememberedInfoRequestChoice(flag: string | undefined): InfoRequestChoice | null {
  return flag === 'link' || flag === 'textback' ? flag : null;
}

/** Resolved capabilities for the current runtime. */
export type RequestCapabilities = {
  /** Running inside the Electron desktop shell at all (false on mobile/browser). */
  desktop: boolean;
  /** Full Disk Access granted (desktop only; always false off-desktop). */
  fda: boolean;
  /** An on-device LLM provider is available (desktop only; always false off-desktop). */
  llm: boolean;
  /** Path 2 (text-back auto-import) is possible: desktop AND FDA AND LLM AND enabled. */
  path2Available: boolean;
};

/** Link-only capabilities — the safe default off-desktop or on any failure. */
export const LINK_ONLY_CAPABILITIES: RequestCapabilities = {
  desktop: false,
  fda: false,
  llm: false,
  path2Available: false,
};

/** The shape the desktop host resolves from `window.__dunbarCapabilities.get()`. */
type HostCapabilities = {
  fda?: unknown;
  /** The selected provider's `isAvailable()` result (`{ available, ... }`) or a bare boolean. */
  llm?: unknown;
  /** Master switch for the text-back path (defaults to true when omitted). */
  textBackEnabled?: unknown;
};

type CapabilitiesBridge = { get: () => Promise<HostCapabilities> };

/** The host-installed bridge, or null when it isn't present (mobile / browser / not-yet-ready). */
export function getCapabilitiesBridge(): CapabilitiesBridge | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const w = window as unknown as { __dunbarCapabilities?: CapabilitiesBridge };
  const bridge = w.__dunbarCapabilities;
  return bridge && typeof bridge.get === 'function' ? bridge : null;
}

/** Coerce the host's `llm` field (a provider `isAvailable()` object or a bare boolean) to a boolean. */
function coerceLlm(llm: unknown): boolean {
  if (typeof llm === 'boolean') return llm;
  if (llm && typeof llm === 'object') return (llm as { available?: unknown }).available === true;
  return false;
}

/**
 * Resolve the request capabilities. Off-desktop this short-circuits to link-only
 * WITHOUT touching the host. On desktop it asks the host bridge; any absence or
 * failure degrades to link-only (desktop:true so the caller can still tell it's
 * the shell). Never throws.
 */
export async function getRequestCapabilities(): Promise<RequestCapabilities> {
  if (!isDesktopShell()) return LINK_ONLY_CAPABILITIES;
  const bridge = getCapabilitiesBridge();
  if (!bridge) return { ...LINK_ONLY_CAPABILITIES, desktop: true };
  try {
    const raw = await bridge.get();
    const fda = raw?.fda === true;
    const llm = coerceLlm(raw?.llm);
    const textBackEnabled = raw?.textBackEnabled !== false; // default on
    return { desktop: true, fda, llm, path2Available: fda && llm && textBackEnabled };
  } catch {
    return { ...LINK_ONLY_CAPABILITIES, desktop: true };
  }
}
