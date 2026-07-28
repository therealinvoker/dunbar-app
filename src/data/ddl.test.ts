/**
 * @jest-environment node
 */
/// <reference types="jest" />

// `addColumnIfMissing` is the guard behind every additive migration in
// `createSchema()`. It lives in `ddl.ts` rather than `db.ts` precisely so it can
// be run against a REAL SQLite engine here — `db.ts` opens a database at import
// time, so a test can't import it. Node env so sql.js loads its asm.js build via
// fs (see `sqljs-driver.test.ts` for the rationale).

import { type SqlJsStatic } from 'sql.js';

import { addColumnIfMissing, DDL } from './ddl';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

/** The demote-bookkeeping columns `createSchema()` adds, as (table, column, decl). */
const DEMOTE_COLUMNS: readonly [string, string, string][] = [
  ['people', 'demoted_last_contact_at', 'INTEGER'],
  ['people', 'demoted_anchor_phase_zero', 'INTEGER'],
  ['touchpoints', 'demoted_at', 'INTEGER'],
];

/**
 * The canonical DDL with the demote columns stripped back out — i.e. the schema an
 * install created before this change has on disk. Derived from the real `DDL` so
 * this can't drift into testing a hand-written fiction.
 */
const LEGACY_DDL = DDL.replace(/\n  demoted_last_contact_at INTEGER,/, '')
  .replace(/,\n  demoted_anchor_phase_zero INTEGER/, '')
  .replace(/,\n  demoted_at INTEGER/, '');

let SQL: SqlJsStatic;
let client: SqlJsClient;

function columnsOf(table: string): string[] {
  return client.getAllSync<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
}

/** Apply the demote migration exactly as `createSchema()` does. */
function migrate(): void {
  for (const [table, column, decl] of DEMOTE_COLUMNS) {
    addColumnIfMissing(client, table, column, decl);
  }
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
});

describe('LEGACY_DDL (the fixture itself)', () => {
  it('should be the canonical DDL minus exactly the demote columns', () => {
    client.execSync(LEGACY_DDL);

    const peopleCols = columnsOf('people');
    const touchpointCols = columnsOf('touchpoints');

    expect(peopleCols).not.toContain('demoted_last_contact_at');
    expect(peopleCols).not.toContain('demoted_anchor_phase_zero');
    expect(touchpointCols).not.toContain('demoted_at');
    expect(peopleCols).toContain('added_lng');
    expect(touchpointCols).toContain('description');
  });
});

describe('addColumnIfMissing — the demote-bookkeeping migration', () => {
  it('should add the columns an install created before this change is missing', () => {
    client.execSync(LEGACY_DDL);

    migrate();

    const peopleCols = columnsOf('people');
    const touchpointCols = columnsOf('touchpoints');

    expect(peopleCols).toContain('demoted_last_contact_at');
    expect(peopleCols).toContain('demoted_anchor_phase_zero');
    expect(touchpointCols).toContain('demoted_at');
  });

  it('should default the new columns to NULL, so no existing row reads as demoted', () => {
    client.execSync(LEGACY_DDL);
    client.runSync(
      `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at)
       VALUES ('p1', 'Ada', 'A', 'inner', 'Weekly', 1000, 900)`,
    );

    migrate();

    const row = client.getFirstSync<{
      last_contact_at: number;
      demoted_last_contact_at: number | null;
      demoted_anchor_phase_zero: number | null;
    }>('SELECT * FROM people WHERE id = ?', ['p1']);

    expect(row?.demoted_last_contact_at).toBeNull();
    expect(row?.demoted_anchor_phase_zero).toBeNull();
    expect(row?.last_contact_at).toBe(1000);
  });

  it('should be a no-op on repeated launches rather than re-running the ALTER', () => {
    client.execSync(LEGACY_DDL);
    migrate();
    const afterFirst = columnsOf('people');

    migrate();
    migrate();

    const afterThird = columnsOf('people');

    expect(afterThird).toEqual(afterFirst);
  });

  it('should be a no-op on a fresh install, where the DDL already declares the columns', () => {
    client.execSync(DDL);
    const beforeMigrate = columnsOf('people');

    migrate();

    const afterMigrate = columnsOf('people');

    expect(afterMigrate).toEqual(beforeMigrate);
  });

  it('should leave stored data untouched when it adds a column', () => {
    client.execSync(LEGACY_DDL);
    client.runSync(
      `INSERT INTO touchpoints (id, person_id, kind, detail, occurred_at, source)
       VALUES ('t1', 'p1', 'Imported', 'from your history', 4242, 'import')`,
    );

    migrate();

    const row = client.getFirstSync<{ occurred_at: number; source: string; demoted_at: number | null }>(
      'SELECT * FROM touchpoints WHERE id = ?',
      ['t1'],
    );

    expect(row?.occurred_at).toBe(4242);
    expect(row?.source).toBe('import');
    expect(row?.demoted_at).toBeNull();
  });
});
