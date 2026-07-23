/**
 * Web/desktop stub for the native SQLite opener. `expo-sqlite` is NEVER used on web: its web build
 * needs a `wa-sqlite.wasm` worker that calls `SharedArrayBuffer` (requires cross-origin isolation),
 * so pulling it in both breaks `expo export --platform web` and crashes the desktop renderer. The
 * desktop/web build talks to the host-provided sql.js client instead (see `db.ts` / `sqljs-driver.ts`).
 *
 * Metro resolves this `.web.ts` variant for the web platform, so `expo-sqlite` stays entirely out of
 * the web bundle. `openDatabaseSync` here is never called — `db.ts` takes the `isWeb` branch.
 */
export function openDatabaseSync(): null {
  return null;
}

/**
 * No-op on web. Native uses this to react to row writes; on desktop the sql.js host drives UI
 * refresh explicitly (or the app bumps versions manually), so there's nothing to subscribe to here.
 */
export function addDatabaseChangeListener(
  _listener: (event: { tableName?: string; rowId?: number }) => void,
): { remove: () => void } {
  return { remove: () => {} };
}
