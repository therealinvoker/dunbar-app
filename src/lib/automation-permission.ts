import { getSetting, setSetting } from '@/data/repository';

/**
 * Persisted marker that macOS Automation control of Messages is currently WORKING for this install.
 *
 * macOS owns the real permission (TCC); this flag only mirrors the LAST send outcome so the app knows
 * whether to nag. It's set the moment a background Messages send succeeds and cleared the moment one
 * comes back denied. That drives the pre-permission primer: we show it (and reset + re-prompt on
 * "Continue") before every Messages send UNTIL the grant sticks, then get out of the way — the primer
 * returns automatically the next time a send is denied (e.g. the user revoked the grant in Settings).
 *
 * Why a flag at all: once denied, macOS NEVER re-prompts on its own, so a naive "just send and see"
 * would strand the user on a dead-end failure. And a naive "reset before every send" would wipe a
 * WORKING grant and re-prompt on every message forever. This flag is what lets us do neither.
 */
export const AUTOMATION_MESSAGES_GRANTED_KEY = 'automation_messages_granted_v1';

/** Read the persisted "Messages Automation is working" flag. Defaults to false (never assume a grant). */
export async function getAutomationGranted(): Promise<boolean> {
  try {
    return (await getSetting(AUTOMATION_MESSAGES_GRANTED_KEY)) === '1';
  } catch {
    return false;
  }
}

/** Persist the "Messages Automation is working" flag. Fire-and-forget; never throws into the UI. */
export function setAutomationGranted(granted: boolean): void {
  void setSetting(AUTOMATION_MESSAGES_GRANTED_KEY, granted ? '1' : '').catch(() => {});
}
