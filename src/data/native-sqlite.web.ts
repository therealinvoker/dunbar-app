/**
 * Web/desktop stub for the native SQLite opener. `expo-sqlite` is never used on web (its web build
 * needs a WASM module Metro can't bundle) — the desktop/web build talks to the sql.js adapter
 * instead. `openDatabaseSync` here is never called; `db.ts` takes the `isWeb` branch. Kept as a
 * no-op so the import resolves and `expo-sqlite` stays out of the web bundle.
 */
export function openDatabaseSync(): null {
  return null;
}

/**
 * No-op on web. Native uses this to react to row writes; on desktop the sql.js host drives UI
 * refresh explicitly (see the desktop bootstrap), so there's nothing to subscribe to here.
 */
export function addDatabaseChangeListener(
  _listener: (event: { tableName?: string; rowId?: number }) => void,
): { remove: () => void } {
  return { remove: () => {} };
}
