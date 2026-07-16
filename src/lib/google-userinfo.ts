import { getUserContactId } from '@/hooks/use-linked-contact';
import { getUserDisplayName, setUserDisplayName } from '@/hooks/use-user-display-name';
import { fetchWithTimeout } from '@/lib/fetch-timeout';
import { GOOGLE_PROFILE_AUTONAME_ENABLED } from '@/lib/gmail';

// Google's OpenID Connect userinfo endpoint. Returns the profile fields granted
// by the `openid` + `userinfo.profile` scopes (name, given_name, family_name…).
const USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';

export type GoogleUserInfo = { name?: string; email?: string };

/**
 * Best-effort read of the signed-in user's OWN Google profile. Returns `null` on
 * ANY failure (network error, non-200, bad JSON) so a caller in the calendar
 * connect flow can never be broken by it. Prefers the full `name`, falling back
 * to `given_name (+ family_name)` when a display name isn't provided.
 */
export async function fetchGoogleUserInfo(accessToken: string): Promise<GoogleUserInfo | null> {
  try {
    const res = await fetchWithTimeout(USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      name?: unknown;
      given_name?: unknown;
      family_name?: unknown;
      email?: unknown;
    };

    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const full = str(data.name);
    const composed = [str(data.given_name), str(data.family_name)].filter(Boolean).join(' ');
    const name = full || composed || undefined;
    const email = str(data.email) || undefined;
    return { name, email };
  } catch {
    return null;
  }
}

/**
 * After a successful Google Calendar connect, best-effort auto-fill the user's
 * OWN display name from their Google profile.
 *
 * Dormant until `GOOGLE_PROFILE_AUTONAME_ENABLED` is flipped (post-review): while
 * the flag is off this returns immediately, so the calendar connect path behaves
 * exactly as it does today. When on, it only sets the name when it is currently
 * EMPTY and no contact card is linked — never clobbering a name the user typed or
 * a linked-card name. Swallows every error: a failure here must not affect the
 * calendar connect result or surface any user-visible error.
 */
export async function maybeAutofillDisplayNameFromGoogle(accessToken: string): Promise<void> {
  if (!GOOGLE_PROFILE_AUTONAME_ENABLED) return;
  try {
    // Only auto-fill when there's nothing to overwrite: empty name AND no linked
    // contact card (a linked card owns the name and keeps it in sync).
    if (getUserDisplayName().trim() || getUserContactId().trim()) return;

    const info = await fetchGoogleUserInfo(accessToken);
    const name = info?.name?.trim();
    if (!name) return;

    // Re-check after the network round-trip in case a name was set meanwhile.
    if (getUserDisplayName().trim() || getUserContactId().trim()) return;
    setUserDisplayName(name);
  } catch {
    // Best-effort only — never let profile auto-naming affect the connect flow.
  }
}
