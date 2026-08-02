/**
 * Typed, safe wrappers around the desktop shell's Contacts write-back opt-in
 * channels. The Electron shell installs two async functions on the app
 * <webview>'s `window` (see dunbar-desktop/preload-app.js):
 *
 *   window.__dunbarEnableContactsWriteback()   → { enabled, authStatus? }
 *   window.__dunbarContactsWritebackState()     → { enabled, authStatus }
 *
 * Everything here is guarded by {@link isDesktopShell}: off-desktop (native /
 * standalone web) the channels don't exist, so each wrapper is an honest no-op —
 * {@link enableContactsWriteback} resolves `{ ok:false, enabled:false }` and
 * {@link isContactsWritebackEnabled} resolves `false`. The wrappers NEVER throw
 * and NEVER reject, so the first-edit opt-in modal can call them freely and the
 * modal simply never surfaces on mobile.
 */
import { isDesktopShell } from '@/lib/desktop-shell';

/** The desktop-installed channels on `window`, or `undefined` off-desktop. */
type WritebackChannels = {
  __dunbarEnableContactsWriteback?: () => Promise<{ enabled?: boolean; authStatus?: string } | null>;
  __dunbarContactsWritebackState?: () => Promise<{ enabled?: boolean; authStatus?: string } | null>;
  __dunbarSyncContactsWriteback?: (personId?: string) => Promise<unknown>;
};

function channels(): WritebackChannels | undefined {
  if (!isDesktopShell() || typeof window === 'undefined') return undefined;
  return window as unknown as WritebackChannels;
}

/** The normalized result of {@link enableContactsWriteback}. */
export type EnableWritebackResult = {
  /** true when the desktop channel was present and responded (false off-desktop / on failure). */
  ok: boolean;
  /** whether write-back is now enabled on the desktop. */
  enabled: boolean;
  /** the resulting Contacts authorization status, when the desktop reported one. */
  authStatus?: string;
};

/**
 * Turn on the desktop's "Let Dunbar update my Contacts" write-back (and trigger
 * its lazy Contacts permission request). A no-op that resolves
 * `{ ok:false, enabled:false }` off-desktop or when the channel is missing /
 * throws. Never throws.
 */
export async function enableContactsWriteback(): Promise<EnableWritebackResult> {
  const fn = channels()?.__dunbarEnableContactsWriteback;
  if (!fn) return { ok: false, enabled: false };
  try {
    const res = await fn();
    return { ok: true, enabled: res?.enabled === true, authStatus: res?.authStatus };
  } catch {
    return { ok: false, enabled: false };
  }
}

/**
 * Whether the desktop's Contacts write-back is already enabled. Resolves `false`
 * off-desktop, when the channel is missing, or on any failure — so the caller
 * treats "unknown" as "not enabled" and may still offer the opt-in. Never throws.
 */
export async function isContactsWritebackEnabled(): Promise<boolean> {
  const fn = channels()?.__dunbarContactsWritebackState;
  if (!fn) return false;
  try {
    const res = await fn();
    return res?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * Fire the desktop's AUTOMATIC per-person Contacts write-back after an edit. Fire-and-forget: the
 * desktop only schedules a debounced pass and gates it on write-back being enabled + authorized (it
 * never prompts for permission), so this is safe to call unconditionally on desktop — no need for the
 * app to poll auth state. A no-op off-desktop / when the channel is missing. NEVER throws or rejects,
 * so an edit handler can `void autoSyncContactsWriteback(id)` without any error handling.
 *
 * @param personId the person whose card should be re-synced (scopes the desktop pass to one person)
 */
export async function autoSyncContactsWriteback(personId?: string): Promise<void> {
  const fn = channels()?.__dunbarSyncContactsWriteback;
  if (!fn) return;
  try {
    await fn(personId);
  } catch {
    /* best-effort — auto-sync must never surface an error to the edit flow */
  }
}
