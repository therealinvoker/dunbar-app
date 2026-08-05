/**
 * Durable, DEVICE-LOCAL memory of whether the Where screen's inline event-detail
 * card (the calendar-event/location preview docked over the map) was last left
 * COLLAPSED (minimized to its single title/handle row) or EXPANDED (the full
 * date/title/description/address/attendee stack).
 *
 * WHY THIS EXISTS. The user wants the preview card MINIMIZED BY DEFAULT with the
 * choice remembered across sessions: a first-ever launch shows it collapsed, and
 * after that whatever the user last left it as is restored on return. A cold boot
 * — a killed-app relaunch, or the full JS-bundle restart `reloadApp()` triggers
 * after a device sync — destroys every in-memory React value, so the remembered
 * state needs a durable SEED that survives it.
 *
 * WHY NOT THE `settings` TABLE. This is per-device UI state and MUST NOT sync
 * between devices. `settings` rows travel in the sync snapshot (`readLocalSnapshot`
 * in `@/lib/sync-devices`) and are UNION-merged by `@/lib/db-merge`, so a value
 * stored there would leak the phone's card state onto the desktop and back — the
 * phone forcing the desktop card shut and vice-versa. Callers therefore inject a
 * DEVICE-LOCAL key/value store the snapshot never reads: `AsyncStorage` on native,
 * `window.localStorage` on the desktop/web build. Nothing here touches the DB, so
 * the value can never reach a snapshot regardless of `SYNC_SNAPSHOT_VERSION`. This
 * mirrors `@/lib/active-circle-memory`, the existing precedent for exactly this
 * class of per-device UI preference.
 *
 * The store is injected rather than imported so the whole module is unit-testable
 * without a running app, and so each surface keeps the read shape it needs — the
 * desktop reads SYNCHRONOUSLY in the state initializer (no flash of the wrong
 * state before paint), which an async-only API could not offer, while native reads
 * asynchronously and seeds the platform default until the read resolves.
 */

/**
 * Storage key holding the last card state as `'1'` (collapsed) or `'0'` (expanded).
 * Shared verbatim by native `AsyncStorage` and desktop `localStorage`; they are
 * separate per-device stores that never meet, so one name is unambiguous.
 */
export const WHERE_CARD_COLLAPSED_STORAGE_KEY = 'dunbar.where.eventCardCollapsed';

/** A device-local store read synchronously — satisfied by `window.localStorage`. */
export type SyncCardStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** A device-local store read asynchronously — satisfied by `AsyncStorage`. */
export type AsyncCardStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

/** The persisted form: `'1'` when collapsed, `'0'` when expanded. */
export function serializeCardCollapsed(collapsed: boolean): string {
  return collapsed ? '1' : '0';
}

/**
 * Validate a raw stored value into a boolean collapsed state. Pure — this is the
 * piece both surfaces share and the piece worth testing hardest.
 *
 * Only the exact strings `'1'` (collapsed) and `'0'` (expanded) are honored.
 * Anything else falls back to `defaultCollapsed`: a missing value (first run), a
 * malformed one (empty string, whitespace, an unexpected token), or a non-string a
 * corrupted store handed back. The default is supplied by the caller because it is
 * platform-specific — minimized on mobile, expanded on desktop/web.
 */
export function resolveCardCollapsed(stored: unknown, defaultCollapsed: boolean): boolean {
  if (stored === '1') return true;
  if (stored === '0') return false;
  return defaultCollapsed;
}

/**
 * Read + validate the remembered card state from a synchronous store (the
 * desktop's `localStorage`). Never throws: a store that denies access (private
 * mode, disabled storage) resolves to `defaultCollapsed`.
 */
export function readCardCollapsedSync(
  store: SyncCardStore | null | undefined,
  defaultCollapsed: boolean,
): boolean {
  let stored: string | null = null;
  try {
    stored = store?.getItem(WHERE_CARD_COLLAPSED_STORAGE_KEY) ?? null;
  } catch {
    // Unreadable store → fall back to the default; see doc above.
  }
  return resolveCardCollapsed(stored, defaultCollapsed);
}

/**
 * Read + validate the remembered card state from an asynchronous store (native
 * `AsyncStorage`). Never rejects — an unreadable store resolves to
 * `defaultCollapsed`.
 */
export async function readCardCollapsed(
  store: AsyncCardStore | null | undefined,
  defaultCollapsed: boolean,
): Promise<boolean> {
  let stored: string | null = null;
  try {
    stored = (await store?.getItem(WHERE_CARD_COLLAPSED_STORAGE_KEY)) ?? null;
  } catch {
    // Unreadable store → fall back to the default; see doc above.
  }
  return resolveCardCollapsed(stored, defaultCollapsed);
}

/**
 * Remember `collapsed` in a synchronous store. Best-effort: a write failure (quota,
 * private mode) only costs the next launch its restore, so it is swallowed.
 */
export function writeCardCollapsedSync(
  store: SyncCardStore | null | undefined,
  collapsed: boolean,
): void {
  try {
    store?.setItem(WHERE_CARD_COLLAPSED_STORAGE_KEY, serializeCardCollapsed(collapsed));
  } catch {
    // Best-effort; see doc above.
  }
}

/** Remember `collapsed` in an asynchronous store. Best-effort — never rejects. */
export async function writeCardCollapsed(
  store: AsyncCardStore | null | undefined,
  collapsed: boolean,
): Promise<void> {
  try {
    await store?.setItem(WHERE_CARD_COLLAPSED_STORAGE_KEY, serializeCardCollapsed(collapsed));
  } catch {
    // Best-effort; see doc above.
  }
}
