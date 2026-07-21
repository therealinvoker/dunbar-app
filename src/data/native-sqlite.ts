/**
 * Native (iOS/Android) SQLite entry point. Re-exports `expo-sqlite`'s synchronous opener.
 *
 * This indirection exists so the WEB/desktop bundle can swap in `native-sqlite.web.ts` (a no-op)
 * via Metro's platform resolution — `expo-sqlite`'s web build statically imports a `wa-sqlite.wasm`
 * module that Metro can't bundle, so pulling it into the web graph breaks `expo export --platform web`.
 * On web we use the sql.js adapter instead (see `db.ts` / `sqljs-driver.ts`).
 */
export { openDatabaseSync, addDatabaseChangeListener } from 'expo-sqlite';
