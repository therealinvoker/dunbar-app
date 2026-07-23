/**
 * Native (iOS/Android) SQLite entry point. Re-exports `expo-sqlite`'s synchronous opener.
 *
 * This indirection exists so the WEB/desktop bundle can swap in `native-sqlite.web.ts` (a no-op)
 * via Metro's platform resolution — `expo-sqlite`'s web build statically imports a `wa-sqlite.wasm`
 * module (and a wasm worker that calls `SharedArrayBuffer`), which Metro can't bundle and which we
 * don't want anywhere near the web graph. On web/desktop we use the host-provided sql.js client
 * instead (see `db.ts` / `sqljs-driver.ts`).
 */
export { openDatabaseSync, addDatabaseChangeListener } from 'expo-sqlite';
