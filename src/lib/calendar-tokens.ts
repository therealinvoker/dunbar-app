/**
 * Per-account Google Calendar refresh-token storage.
 *
 * A refresh token is long-lived and lets the background sync service mint fresh
 * access tokens WITHOUT the user re-authing — the whole point of the auto-sync.
 * Tokens are keyed by the account's email so multiple connected accounts are
 * supported side by side.
 *
 * STORAGE BACKEND — deliberate, OTA-safe choice. Tokens live in the app's local
 * SQLite `settings` table via the repository helpers. This works identically on
 * native (iOS) and the Electron/desktop web build, needs no native module, and
 * ships over-the-air. The trade-off is at-rest encryption: the settings table is
 * plaintext-on-device, the same trust level as the rest of Dunbar's local-first
 * data (contacts, meetings, message metadata).
 *
 * The backend is isolated behind the `tokenStore` adapter below so it can be
 * swapped to `expo-secure-store` (Keychain / Keystore) in a future NATIVE BUILD
 * — a code-only change here plus adding the dependency — without touching any
 * caller. `expo-secure-store` is a native module, so adding it is not an OTA
 * change; that's why it isn't used today.
 */
import { deleteSetting, getSetting, setSetting } from '@/data/repository';

/** Namespace prefix so calendar tokens never collide with other settings keys. */
const TOKEN_KEY_PREFIX = 'cal_refresh_token::';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function tokenKey(email: string): string {
  return `${TOKEN_KEY_PREFIX}${normalizeEmail(email)}`;
}

/**
 * Storage adapter. Swap this single object to `expo-secure-store`
 * (`setItemAsync` / `getItemAsync` / `deleteItemAsync`) once that native module
 * is added to a build — every function below goes through it.
 */
const tokenStore = {
  async set(key: string, value: string): Promise<void> {
    await setSetting(key, value);
  },
  async get(key: string): Promise<string | null> {
    return (await getSetting(key)) ?? null;
  },
  async delete(key: string): Promise<void> {
    await deleteSetting(key);
  },
};

/** Persist (or replace) the refresh token for a connected account. No-op for a blank email/token. */
export async function saveCalendarRefreshToken(email: string, refreshToken: string): Promise<void> {
  const normalized = normalizeEmail(email);
  if (!normalized || !refreshToken) return;
  await tokenStore.set(tokenKey(normalized), refreshToken);
}

/** The stored refresh token for an account, or `null` when none is on file. */
export async function getCalendarRefreshToken(email: string): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return tokenStore.get(tokenKey(normalized));
}

/** Forget one account's refresh token (revoked token, or that account removed). */
export async function deleteCalendarRefreshToken(email: string): Promise<void> {
  const normalized = normalizeEmail(email);
  if (!normalized) return;
  await tokenStore.delete(tokenKey(normalized));
}

/** Forget every listed account's refresh token (full calendar disconnect). */
export async function clearCalendarRefreshTokens(emails: readonly string[]): Promise<void> {
  await Promise.all(emails.map((email) => deleteCalendarRefreshToken(email)));
}
