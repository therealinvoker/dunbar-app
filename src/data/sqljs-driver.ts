/**
 * Synchronous sql.js adapter — the desktop/web SQLite driver.
 *
 * WHY: `repository.ts`, `circles.ts`, `seed.ts`, etc. call SYNCHRONOUS `expo-sqlite` APIs directly
 * (`execSync`, `getAllSync`, `withTransactionSync`) and via Drizzle (`drizzle-orm/expo-sqlite`, which
 * calls `client.prepareSync(sql)` → `stmt.executeSync(params)` / `stmt.executeForRawResultSync(...)`).
 * An async `better-sqlite3`-over-IPC bridge would force an async rewrite of the whole repository.
 * Instead we run a WASM SQLite (sql.js) which is FULLY SYNCHRONOUS once initialized, and expose an
 * object matching the exact subset of the `SQLiteDatabase` interface the app + Drizzle use. The only
 * async step is loading the WASM (`initSqlJs`), done by the host (Electron preload) BEFORE the RN
 * bundle imports `db.ts`, so `db.ts` can grab a ready instance synchronously.
 *
 * Persistence: the DB is in-memory; after writes we debounce `db.export()` (raw bytes) back to the
 * host, which writes the canonical `dunbar.db` file. Survives restart.
 *
 * The NATIVE path is untouched — this module is only wired in when `Platform.OS === 'web'`.
 */

// Type-only import — erased at runtime, so the native RN bundle never pulls in sql.js.
import type { BindParams, Database, SqlJsStatic, SqlValue, Statement } from 'sql.js';

/** Result of a statement execution — matches what Drizzle's expo-sqlite session reads. */
type ExecuteResult = {
  changes: number;
  lastInsertRowId: number;
  getAllSync: () => Record<string, unknown>[];
  getFirstSync: () => Record<string, unknown> | null;
};
type RawExecuteResult = { getAllSync: () => unknown[][] };

/** SQLite accepts numbers/strings/null/Uint8Array; coerce JS booleans/undefined the app may pass. */
function normalizeParams(params: readonly unknown[] | undefined): BindParams {
  if (!params) return [];
  return params.map((p) => {
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p === undefined) return null;
    return p as SqlValue;
  });
}

const WRITE_RE = /^\s*(insert|update|delete|replace|create|alter|drop|begin|commit|release|savepoint|pragma)/i;

/** A prepared statement wrapper exposing the methods Drizzle's `ExpoSQLitePreparedQuery` calls. */
class SqlJsStatement {
  private readonly stmt: Statement;
  private readonly isWrite: boolean;

  constructor(
    private readonly db: Database,
    sql: string,
    private readonly onWrite: () => void,
    private readonly lastRowId: () => number,
  ) {
    this.stmt = db.prepare(sql);
    this.isWrite = WRITE_RE.test(sql);
  }

  private rowsAsObjects(params?: unknown[]): Record<string, unknown>[] {
    this.stmt.reset();
    this.stmt.bind(normalizeParams(params));
    const rows: Record<string, unknown>[] = [];
    while (this.stmt.step()) rows.push(this.stmt.getAsObject());
    return rows;
  }

  private rowsAsArrays(params?: unknown[]): unknown[][] {
    this.stmt.reset();
    this.stmt.bind(normalizeParams(params));
    const rows: unknown[][] = [];
    while (this.stmt.step()) rows.push(this.stmt.get());
    return rows;
  }

  /** Object-mode execute — backs Drizzle `.run()` / `.all()` / `.get()` (no explicit fields). */
  executeSync(params?: unknown[]): ExecuteResult {
    const rows = this.rowsAsObjects(params);
    const changes = this.db.getRowsModified();
    const lastInsertRowId = this.lastRowId();
    if (this.isWrite) this.onWrite();
    return {
      changes,
      lastInsertRowId,
      getAllSync: () => rows,
      getFirstSync: () => rows[0] ?? null,
    };
  }

  /** Array-mode execute — backs Drizzle `.values()` (used for field-mapped selects). */
  executeForRawResultSync(params?: unknown[]): RawExecuteResult {
    const rows = this.rowsAsArrays(params);
    return { getAllSync: () => rows };
  }

  finalizeSync(): void {
    this.stmt.free();
  }
}

/**
 * The synchronous SQLite client. Implements the raw `expo-sqlite` methods the app uses directly
 * (`execSync`, `getAllSync`, `getFirstSync`, `runSync`, `withTransactionSync`) AND `prepareSync`,
 * which Drizzle drives. `export()` / `close` support the host's persistence + rehydrate.
 */
export class SqlJsClient {
  private readonly lastRowIdStmt: Statement;

  constructor(
    private readonly db: Database,
    private readonly schedulePersist: () => void,
  ) {
    this.lastRowIdStmt = db.prepare('SELECT last_insert_rowid() AS id');
  }

  private lastInsertRowId(): number {
    this.lastRowIdStmt.reset();
    this.lastRowIdStmt.step();
    const v = this.lastRowIdStmt.get()[0];
    return typeof v === 'number' ? v : Number(v ?? 0);
  }

  prepareSync(sql: string): SqlJsStatement {
    return new SqlJsStatement(this.db, sql, this.schedulePersist, () => this.lastInsertRowId());
  }

  execSync(sql: string): void {
    this.db.run(sql); // sql.js run() executes every statement in a multi-statement string
    this.schedulePersist();
  }

  getAllSync<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      const rows: unknown[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows as T[];
    } finally {
      stmt.free();
    }
  }

  getFirstSync<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | null {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      return (stmt.step() ? (stmt.getAsObject() as T) : null) ?? null;
    } finally {
      stmt.free();
    }
  }

  runSync(sql: string, params?: unknown[]): { changes: number; lastInsertRowId: number } {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      stmt.step();
    } finally {
      stmt.free();
    }
    const result = { changes: this.db.getRowsModified(), lastInsertRowId: this.lastInsertRowId() };
    this.schedulePersist();
    return result;
  }

  withTransactionSync(fn: () => void): void {
    this.db.run('BEGIN');
    try {
      fn();
      this.db.run('COMMIT');
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    }
    this.schedulePersist();
  }

  /** Raw bytes of the current DB — the host writes these to the canonical file. */
  export(): Uint8Array {
    return this.db.export();
  }

  closeSync(): void {
    this.lastRowIdStmt.free();
    this.db.close();
  }
}

/**
 * Build a {@link SqlJsClient} from an initialized sql.js module and optional existing DB bytes.
 * `onPersist` (if given) receives the exported bytes, debounced after writes, so the host can flush
 * to disk. Pass `null`/empty bytes for a fresh DB (the caller then runs `createSchema` + seed).
 */
export function createSqlJsClient(
  SQL: SqlJsStatic,
  bytes: Uint8Array | null,
  onPersist?: (bytes: Uint8Array) => void,
  debounceMs = 250,
): SqlJsClient {
  const db = new SQL.Database(bytes && bytes.length > 0 ? bytes : null);
  // In-memory DB: WAL doesn't apply; durability comes from exporting bytes to the host. FKs on to
  // match native behavior.
  db.run('PRAGMA foreign_keys = ON;');

  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedulePersist = (): void => {
    if (!onPersist) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onPersist(db.export());
    }, debounceMs);
  };

  return new SqlJsClient(db, schedulePersist);
}
