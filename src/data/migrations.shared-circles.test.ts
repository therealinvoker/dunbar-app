/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Exercises the Case B id-rewrite migration (SCOPE_SHARED_CONTRIBUTION_IDS_SQL)
// against a REAL SQLite via the sql.js sync adapter — the same engine the
// desktop/web path runs — so the rewrite, idempotency, and collision handling
// are proven end to end rather than reasoned about. Node env so sql.js loads its
// asm.js build via fs (mirrors shared-circles.test.ts / sqljs-driver.test.ts).

import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import { SCOPE_SHARED_CONTRIBUTION_IDS_SQL } from './migrations';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;
let client: SqlJsClient;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
});

/** Insert a contribution row with an explicit id (bypassing the app id builders). */
function insert(id: string, sharedCircleId: string, contributorId = 'p-alice'): void {
  client.execSync(
    `INSERT INTO shared_circle_contributions (id, shared_circle_id, contributor_id, name, updated_at, deleted)
     VALUES ('${id}', '${sharedCircleId}', '${contributorId}', 'Grace', 1, 0)`,
  );
}

function ids(): string[] {
  return client
    .getAllSync<{ id: string }>(`SELECT id FROM shared_circle_contributions ORDER BY id`)
    .map((r) => r.id);
}

function runMigration(): void {
  for (const sql of SCOPE_SHARED_CONTRIBUTION_IDS_SQL) client.execSync(sql);
}

describe('SCOPE_SHARED_CONTRIBUTION_IDS_SQL', () => {
  it('should rewrite a legacy 2-part id to the circle-scoped 3-part form', () => {
    insert('p-alice:local-1', 'circle-1');

    runMigration();

    expect(ids()).toEqual(['circle-1:p-alice:local-1']);
  });

  it('should leave an already circle-scoped id untouched', () => {
    insert('circle-1:p-alice:local-1', 'circle-1');

    runMigration();

    expect(ids()).toEqual(['circle-1:p-alice:local-1']);
  });

  it('should be idempotent across repeated launches', () => {
    insert('p-alice:local-1', 'circle-1');

    runMigration();
    runMigration();
    runMigration();

    expect(ids()).toEqual(['circle-1:p-alice:local-1']);
  });

  it('should rewrite each per-circle row independently for the same contributor+contact', () => {
    // The old (colliding) world could only hold one of these; a fresh install
    // that already has both circle-scoped rows must both survive the migration.
    insert('circle-1:p-alice:local-1', 'circle-1');
    insert('circle-2:p-alice:local-1', 'circle-2');

    runMigration();

    expect(ids()).toEqual(['circle-1:p-alice:local-1', 'circle-2:p-alice:local-1']);
  });

  it('should dedupe (skip, not throw) when a rewrite would collide with an existing row', () => {
    // Legacy row `circle-1:p-x:l` (its shared_circle_id is a bare pid, so it does
    // NOT start with `<its own circle>:`) would rewrite to `p-x:circle-1:p-x:l`…
    // Construct a genuine collision: a legacy 2-part row whose rewrite equals an
    // already-present 3-part row's id. Old id `p-alice:local-1` in circle
    // `circle-1` → rewrites to `circle-1:p-alice:local-1`, which already exists.
    insert('circle-1:p-alice:local-1', 'circle-1');
    insert('p-alice:local-1', 'circle-1', 'p-alice');

    // UPDATE OR IGNORE: the pre-existing 3-part row wins; the legacy row is left
    // as-is rather than throwing a PRIMARY KEY conflict.
    expect(() => runMigration()).not.toThrow();

    const rows = ids();
    expect(rows).toContain('circle-1:p-alice:local-1');
    // The colliding legacy row survives untouched under its old id (no data loss,
    // no crash); it simply isn't reachable by circle-scoped lookups.
    expect(rows).toContain('p-alice:local-1');
  });
});
