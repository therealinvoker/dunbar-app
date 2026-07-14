/**
 * Connected Google Calendar accounts. The Calendar connector can hold MORE than
 * one account, so the connected marker (`CAL_CONNECTED_SETTING_KEY`) now stores
 * a JSON list of `{ email, message }`. These helpers are pure so the parse /
 * serialize / add-or-update logic stays unit-testable without a database.
 */
export type CalendarAccount = {
  /** The account's own address (primary calendar id), lower-cased. */
  email: string;
  /** The per-import success summary shown while that account is connected. */
  message: string;
};

function normalize(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Parse the persisted connected marker into a list of accounts. Backward
 * compatible: a legacy plain success-summary string (the pre-list format) is
 * read as a single anonymous account so a returning user still shows connected.
 */
export function parseCalendarAccounts(raw: string | undefined | null): CalendarAccount[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
        .map((a) => ({
          email: normalize(a.email),
          message: typeof a.message === 'string' ? a.message : '',
        }));
    }
  } catch {
    // Not JSON → the legacy single-string marker; treat it as one account.
  }
  return [{ email: '', message: trimmed }];
}

/** Serialize the accounts list back to the persisted marker value. */
export function serializeCalendarAccounts(accounts: CalendarAccount[]): string {
  return JSON.stringify(accounts);
}

/**
 * Add a freshly-imported account, or update its message if already present
 * (matched by email). A legacy anonymous entry (empty email, from a migrated
 * single-string marker) is upgraded in place the first time a real email is
 * learned — so a Refresh of the original account collapses back to one entry
 * instead of duplicating. This trades an exact per-account count in the rare
 * "add a different account straight from a legacy state" case for the common,
 * expected refresh behavior; per-account data management is intentionally out
 * of scope (meetings are keyed by attendee, not by importing account).
 */
export function addOrUpdateCalendarAccount(
  accounts: CalendarAccount[],
  account: CalendarAccount,
): CalendarAccount[] {
  const email = normalize(account.email);
  const next: CalendarAccount = { email, message: account.message };

  if (email) {
    const exact = accounts.findIndex((a) => a.email === email);
    if (exact >= 0) {
      const copy = accounts.slice();
      copy[exact] = next;
      return copy;
    }
    const anon = accounts.findIndex((a) => a.email === '');
    if (anon >= 0) {
      const copy = accounts.slice();
      copy[anon] = next;
      return copy;
    }
  }
  return [...accounts, next];
}

/**
 * Subtitle for the Google Calendar row, derived from the connected accounts.
 * One account keeps the familiar per-import summary; multiple accounts surface
 * the count plus the known emails so the row reflects every connection.
 */
export function calendarAccountsSubtitle(accounts: CalendarAccount[]): string | undefined {
  if (accounts.length === 0) return undefined;
  if (accounts.length === 1) {
    const [only] = accounts;
    return only.message || only.email || 'Connected';
  }
  const emails = accounts.map((a) => a.email).filter(Boolean);
  const suffix = emails.length ? ` · ${emails.join(', ')}` : '';
  return `${accounts.length} Google accounts${suffix}`;
}
