import { asc, eq, isNotNull, isNull, like } from 'drizzle-orm';

import { db, expoDb } from '@/data/db';
import * as schema from '@/data/schema';
import type { CircleInsert, CircleRow } from '@/data/schema';
import { bumpVersion } from '@/data/store';
import type { Cadence } from '@/data/types';
import {
  BUILTIN_CIRCLES,
  type CircleDef,
  deriveTint,
  INTAKE_CIRCLE,
  INTAKE_CIRCLE_KEY,
  insertCircle,
  makeCircleKey,
  orphanCirclePersonIds,
  resequence,
  setRingOrder,
  sortCircles,
  TERMINAL_CIRCLE_KEY,
} from '@/lib/circles';

/**
 * Database gateway for the circle registry (see `@/lib/circles` for the pure
 * model). Reads are served from a synchronously-loaded in-memory cache so hot
 * paths — `rowToPerson`'s cadence lookup, `useCircleColors`'s palette build —
 * never hit SQLite per call. Writes refresh the cache and bump the reactive
 * store so every subscriber re-resolves the live list.
 */

let cache: CircleDef[] | null = null;

/**
 * The Cadence word for a per-circle days value (mirrors `cadenceWordForDays` in
 * repository.ts). Inlined here so `deleteCircle`'s member reassignment can stamp
 * the same locked/`circleUpdatedAt` patch that {@link manualCircleMovePatch}
 * writes WITHOUT importing repository.ts — that import would create a
 * circles ↔ repository cycle that breaks the many test suites which spread
 * `jest.requireActual('@/data/repository')`.
 */
function cadenceWordForDays(days: number): Cadence {
  if (days <= 0) return 'Yearly';
  if (days <= 10) return 'Weekly';
  if (days <= 45) return 'Monthly';
  if (days <= 135) return 'Quarterly';
  return 'Yearly';
}

function rowToDef(r: CircleRow): CircleDef {
  return {
    key: r.key,
    label: r.label,
    shortLabel: r.shortLabel,
    position: r.position,
    color: r.color ?? undefined,
    tint: r.tint ?? undefined,
    cadenceDays: r.cadenceDays,
    softLimit: r.softLimit ?? undefined,
    isBuiltin: r.isBuiltin === 1,
    isTerminal: r.isTerminal === 1,
  };
}

/**
 * Build an insert row. `updatedAt` is left NULL for SEEDED built-ins (a fresh
 * install's untouched circles must read as "oldest" so any real edit on a peer
 * wins the last-write-wins merge) and set to `createdAt` for a user-CREATED
 * circle (`addCircle`), which is itself a real edit that should propagate.
 */
function defToInsert(def: CircleDef, now: number, updatedAt: number | null = null): CircleInsert {
  return {
    key: def.key,
    label: def.label,
    shortLabel: def.shortLabel,
    position: def.position,
    color: def.color ?? null,
    tint: def.tint ?? null,
    cadenceDays: def.cadenceDays,
    softLimit: def.softLimit ?? null,
    isBuiltin: def.isBuiltin ? 1 : 0,
    isTerminal: def.isTerminal ? 1 : 0,
    createdAt: now,
    updatedAt,
    deletedAt: null,
  };
}

/**
 * Read the ordered registry straight from the DB (or built-ins on web/no-db).
 * Tombstoned rows (`deletedAt IS NOT NULL`) are filtered out so a soft-deleted
 * circle disappears from every list while its row lingers for sync convergence.
 */
function readFromDb(): CircleDef[] {
  if (!db) return [...BUILTIN_CIRCLES];
  const rows = db
    .select()
    .from(schema.circles)
    .where(isNull(schema.circles.deletedAt))
    .orderBy(asc(schema.circles.position))
    .all();
  if (rows.length === 0) return [...BUILTIN_CIRCLES];
  return sortCircles(rows.map(rowToDef));
}

/** Populate the cache from the DB. Called once at startup (before first read). */
export function loadCirclesSync(): void {
  cache = readFromDb();
}

function refresh(): void {
  cache = readFromDb();
}

/**
 * Re-read the cached registry from SQLite. For callers that write circle rows
 * WITHOUT going through this module's writers — namely the device-sync apply
 * (`applyMergedSnapshot`), which upserts the merged registry straight into the
 * table. Without it the cache keeps serving the pre-sync list, so a circle the
 * peer deleted stays on screen even though its row is correctly tombstoned
 * locally, and a later `reorderCircles` can write that stale row back with a
 * fresh `updatedAt` and revive the deletion. Idempotent and cheap (one indexed
 * read of a table with a handful of rows).
 */
export function refreshCirclesCache(): void {
  refresh();
}

/**
 * The ordered registry (closest → most distant), served from cache. Falls back
 * to the built-in five when the cache hasn't loaded yet or on web/no-db.
 */
export function getCirclesSync(): CircleDef[] {
  if (!cache) cache = readFromDb();
  return cache;
}

/** Async accessor for reactive hooks (`useDbValue`). */
export async function listCircles(): Promise<CircleDef[]> {
  return getCirclesSync();
}

/**
 * Migrate/seed the registry. Idempotent: if the `circles` table already holds
 * rows, does nothing. On an empty table (fresh install OR an existing install
 * upgrading to the registry) it inserts the built-in five, carrying over any
 * per-circle cadence the user had customised under the legacy `cadence_days`
 * settings blob so their rhythm is preserved. Existing `people.circle` keys
 * (inner … network) keep resolving because they map onto these built-in rows.
 */
export function seedCirclesIfNeeded(): void {
  if (!db || !expoDb) return;
  const existing = db.select({ key: schema.circles.key }).from(schema.circles).all();
  if (existing.length > 0) {
    refresh();
    return;
  }

  const overrides = readLegacyCadenceOverrides();
  const now = Date.now();
  const database = db;
  expoDb.withTransactionSync(() => {
    for (const def of BUILTIN_CIRCLES) {
      const cadenceDays = overrides[def.key] ?? def.cadenceDays;
      database.insert(schema.circles).values(defToInsert({ ...def, cadenceDays }, now)).run();
    }
  });
  refresh();
}

/**
 * Ensure the special intake ("New") circle exists. Non-destructive and
 * idempotent: inserts the `'new'` built-in row only when it's missing, so fresh
 * installs (which just seeded the built-in five) and existing installs alike
 * gain the intake circle without touching any other row. Runs after
 * `seedCirclesIfNeeded` at startup. No-ops on web/no-db.
 */
export function ensureIntakeCircle(now: number = Date.now()): void {
  if (!db || !expoDb) return;
  const existing = db
    .select({ key: schema.circles.key, label: schema.circles.label, shortLabel: schema.circles.shortLabel })
    .from(schema.circles)
    .where(eq(schema.circles.key, INTAKE_CIRCLE_KEY))
    .get();
  if (existing) {
    // Reconcile the canonical title on upgrade: installs that seeded the intake
    // circle under an older label (e.g. "New" or "New and Updated") are retitled
    // to the current `INTAKE_CIRCLE.label` ("New Friends"). Bump `updatedAt` so the
    // retitle propagates by last-write-wins in `resolveCircleRegistry` — without it
    // both sides keep a NULL stamp and the merge falls back to a lexicographic
    // tie-break that can let a mid-rollout peer's STALE title win (e.g. "New" beats
    // "New Friends"), stranding the old name on the other device. Idempotent — only
    // writes (and only bumps) when the title actually differs.
    if (existing.label !== INTAKE_CIRCLE.label || existing.shortLabel !== INTAKE_CIRCLE.shortLabel) {
      db.update(schema.circles)
        .set({ label: INTAKE_CIRCLE.label, shortLabel: INTAKE_CIRCLE.shortLabel, updatedAt: now })
        .where(eq(schema.circles.key, INTAKE_CIRCLE_KEY))
        .run();
    }
    refresh();
    return;
  }
  db.insert(schema.circles).values(defToInsert(INTAKE_CIRCLE, Date.now())).run();
  refresh();
}

/**
 * Read the legacy per-circle cadence override the app stored as a JSON blob in
 * `settings['cadence_days']` before the registry existed, so the migration can
 * preserve it. Read directly (not via the repository) to keep this module free
 * of a repository dependency.
 */
function readLegacyCadenceOverrides(): Record<string, number> {
  const out: Record<string, number> = {};
  if (!db) return out;
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, 'cadence_days')).get();
  if (!row?.value) return out;
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = Math.round(v);
    }
  } catch {
    // Corrupt blob → ignore, fall back to built-in defaults.
  }
  return out;
}

/**
 * Reorder the ring circles to the given closest → most-distant key order and
 * persist every circle's re-sequenced position in one transaction. Terminal
 * (Network) stays pinned last regardless of the incoming order. Refreshes the
 * cache and bumps the store so the pager, pickers, and diagram re-order live.
 */
export async function reorderCircles(orderedRingKeys: string[], now: number = Date.now()): Promise<void> {
  if (!db || !expoDb) return;
  const current = new Map(getCirclesSync().map((d) => [d.key, d.position]));
  const next = setRingOrder(getCirclesSync(), orderedRingKeys);
  const database = db;
  expoDb.withTransactionSync(() => {
    for (const d of next) {
      // Only rows whose position actually MOVED are an edit — stamp `updatedAt`
      // on those so the reorder propagates by last-write-wins; leave untouched
      // rows unstamped so they don't spuriously win a merge on the other fields.
      const moved = current.get(d.key) !== d.position;
      database
        .update(schema.circles)
        .set(moved ? { position: d.position, updatedAt: now } : { position: d.position })
        .where(eq(schema.circles.key, d.key))
        .run();
    }
  });
  refresh();
  bumpVersion();
}

/**
 * SOFT-delete a circle: TOMBSTONE the row (`deletedAt`/`updatedAt = now`) instead
 * of removing it, first reassigning every member (people whose `circle` is the
 * deleted key) to `reassignToKey`. Refuses to delete the terminal (Network) or
 * intake (New) special circles, or reassign into the intake inbox. Runs in one
 * transaction: repoint members with the shared {@link manualCircleMovePatch}
 * (locked + `circleUpdatedAt = now`, so the reassignment itself SYNCS by
 * last-write-wins), tombstone the circle row, and re-sequence the remaining
 * live circles. The tombstoned row STAYS in the table so the deletion converges
 * across devices (see `resolveCircleRegistry`); reads filter it out. `now` is
 * injectable for deterministic tests.
 *
 * The member reassignment writes the same patch as `manualCircleMovePatch`
 * (circle + resolved cadence + `circleLocked` + `circleUpdatedAt = now`) so the
 * reassignment itself SYNCS by last-write-wins; it's inlined (rather than
 * imported from repository.ts) to avoid a circles ↔ repository import cycle.
 */
export async function deleteCircle(key: string, reassignToKey: string, now: number = Date.now()): Promise<void> {
  if (!db || !expoDb) return;
  const defs = getCirclesSync();
  const victim = defs.find((d) => d.key === key);
  const target = defs.find((d) => d.key === reassignToKey);
  // Never delete the terminal (Network) or intake (New) special circles, and
  // never reassign a deleted circle's members INTO the intake inbox.
  if (
    !victim ||
    victim.isTerminal ||
    victim.key === INTAKE_CIRCLE_KEY ||
    !target ||
    key === reassignToKey ||
    reassignToKey === INTAKE_CIRCLE_KEY
  ) {
    return;
  }

  const database = db;
  const current = new Map(defs.map((d) => [d.key, d.position]));
  // Re-sequence only the circles that SURVIVE (the victim is tombstoned, not
  // removed) so remaining positions stay dense.
  const remaining = resequence(defs.filter((d) => d.key !== key));
  expoDb.withTransactionSync(() => {
    // Reassign members and stamp each moved person's circle move (last-write-wins)
    // so the reassignment propagates on the next sync. Mirrors the
    // `manualCircleMovePatch` shape (locked + `circleUpdatedAt`), inlined to
    // avoid the circles ↔ repository import cycle.
    database
      .update(schema.people)
      .set({
        circle: reassignToKey,
        cadence: cadenceWordForDays(target.cadenceDays),
        circleLocked: 1,
        circleUpdatedAt: now,
      })
      .where(eq(schema.people.circle, key))
      .run();
    // Tombstone the circle row (keep it for cross-device convergence).
    database
      .update(schema.circles)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.circles.key, key))
      .run();
    for (const d of remaining) {
      const moved = current.get(d.key) !== d.position;
      database
        .update(schema.circles)
        .set(moved ? { position: d.position, updatedAt: now } : { position: d.position })
        .where(eq(schema.circles.key, d.key))
        .run();
    }
  });
  refresh();
  // If the deleted circle was SHARED, deleting it implies UN-SHARING: tear down its
  // shared-circle state so it stops appearing as a shareable target (the person
  // detail "Shared circles" picker), stops being pulled from the relay (the
  // scheduler enumerates `listSharedCircles`), and can't be resurrected by a later
  // relay pull or full-DB hydrate — `stopSharingCircle` drops the local registry
  // rows, un-shares the `shared_circle_for` triad, and stamps the id-keyed delete
  // tombstone that `listSharedCircles`/`createSharedCircle` honour authoritatively.
  // Only entered when a `shared_circle_for:<key>` mapping actually exists, and
  // lazily required so a plain circle delete never loads the relay/invite stack —
  // AND to avoid a circles → invite-link → repository → circles static import cycle
  // (the same cycle the module's other helpers are inlined to dodge). Best-effort:
  // `stopSharingCircle` never throws.
  const sharedMapping = database
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, `shared_circle_for:${key}`))
    .get();
  if (sharedMapping?.value) {
    const { stopSharingCircle } =
      require('@/lib/shared-circles/invite-link') as typeof import('@/lib/shared-circles/invite-link');
    await stopSharingCircle(key, now);
  }
  bumpVersion();
}

/**
 * Startup heal for the PRE-FIX ghost shared circle. A circle DELETED before
 * `deleteCircle` learned to tear down shared state leaves a live
 * `shared_circle_for:<k>` mapping and a relay-only `shared_circles` registry row
 * behind, so the deleted circle keeps showing in the person-detail picker and keeps
 * being pulled from the relay every sync (a local-only delete can't win because the
 * registry row is preserved across full-DB replaces and re-seeded by the relay).
 * This completes the un-share for every `shared_circle_for:<k>` mapping whose LOCAL
 * circle `<k>` is tombstoned: it stamps the AUTHORITATIVE id-keyed delete tombstone
 * (`shared_circle_deleted:<id>`, grow-only, sync-riding — the same one `deleteCircle`
 * now writes), stamps the localKey un-share tomb, drops the mapping triad, and tears
 * down the registry rows. Kept in raw drizzle here (not via `stopSharingCircle`) so
 * the synchronous startup path stays free of the circles → invite-link → repository
 * → circles cycle. Idempotent + DB-guarded: healed mappings are deleted, so a re-run
 * matches nothing; the fast path returns when no circle is tombstoned.
 */
export function healDeletedSharedCircleMappings(now: number = Date.now()): void {
  if (!db || !expoDb) return;
  const database = db;
  const deletedKeys = new Set(
    database
      .select({ key: schema.circles.key })
      .from(schema.circles)
      .where(isNotNull(schema.circles.deletedAt))
      .all()
      .map((r) => r.key),
  );
  if (deletedKeys.size === 0) return;

  const MAP_PREFIX = 'shared_circle_for:';
  const ghosts = database
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(like(schema.settings.key, `${MAP_PREFIX}%`))
    .all()
    .map((m) => ({ localKey: m.key.slice(MAP_PREFIX.length), sharedId: m.value }))
    .filter((g) => g.sharedId && deletedKeys.has(g.localKey));
  if (ghosts.length === 0) return;

  const growOnly = (key: string): void => {
    const existing = database
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, key))
      .get();
    const prev = Number(existing?.value ?? '');
    const at = Number.isFinite(prev) ? Math.max(prev, now) : now;
    database
      .insert(schema.settings)
      .values({ key, value: String(at) })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: String(at) } })
      .run();
  };

  expoDb.withTransactionSync(() => {
    for (const { localKey, sharedId } of ghosts) {
      // Authoritative id-keyed delete tombstone + localKey un-share tomb.
      growOnly(`shared_circle_deleted:${sharedId}`);
      growOnly(`shared_circle_for_tomb:${localKey}`);
      // Drop the live mapping + its share-at companion.
      database.delete(schema.settings).where(eq(schema.settings.key, `${MAP_PREFIX}${localKey}`)).run();
      database.delete(schema.settings).where(eq(schema.settings.key, `shared_circle_for_at:${localKey}`)).run();
      // Tear down the relay-only registry rows for the deleted circle.
      database
        .delete(schema.sharedCircleContributions)
        .where(eq(schema.sharedCircleContributions.sharedCircleId, sharedId))
        .run();
      database
        .delete(schema.sharedCircleMembers)
        .where(eq(schema.sharedCircleMembers.sharedCircleId, sharedId))
        .run();
      database.delete(schema.sharedCircles).where(eq(schema.sharedCircles.id, sharedId)).run();
    }
  });
  bumpVersion();
}

/**
 * Startup heal for people stranded in a TOMBSTONED circle. `applyMergedSnapshot`
 * repoints such people to Network on every sync, but rows that predate that rule
 * (or predate its `circleLocked` fix) are already sitting on a dead key: they
 * render on no board and keep a deleted circle looking referenced. This applies
 * the SAME pure rule ({@link orphanCirclePersonIds}) to the live DB so the bad
 * state clears without waiting for — or requiring — another sync.
 *
 * Scoped to people whose circle is present-but-tombstoned, so the "key absent from
 * the registry" branch can never fire here: at startup that would mean a partially
 * seeded table, not a real orphan. Only `circle` is rewritten — `circleLocked` and
 * `circleUpdatedAt` are preserved, so a deliberate pin still resists auto-sorting
 * and the merge keeps resolving it by last-write-wins. Idempotent + DB-guarded:
 * once repointed nobody matches, and it returns immediately when nothing is
 * tombstoned. Returns how many people moved (for tests/diagnostics).
 */
export function healOrphanedCircleMembers(): number {
  if (!db || !expoDb) return 0;
  const database = db;
  const circles = database
    .select({ key: schema.circles.key, deletedAt: schema.circles.deletedAt })
    .from(schema.circles)
    .all();
  const deletedKeys = new Set(circles.filter((c) => c.deletedAt != null).map((c) => c.key));
  if (deletedKeys.size === 0) return 0;

  const stranded = database
    .select({
      id: schema.people.id,
      circle: schema.people.circle,
      circleLocked: schema.people.circleLocked,
      circleUpdatedAt: schema.people.circleUpdatedAt,
    })
    .from(schema.people)
    .all()
    .filter((p) => deletedKeys.has(p.circle));
  const orphanIds = orphanCirclePersonIds(stranded, circles);
  if (orphanIds.length === 0) return 0;

  expoDb.withTransactionSync(() => {
    for (const id of orphanIds) {
      database
        .update(schema.people)
        .set({ circle: TERMINAL_CIRCLE_KEY })
        .where(eq(schema.people.id, id))
        .run();
    }
  });
  bumpVersion();
  return orphanIds.length;
}

/**
 * Rename a circle: store the new label and a derived `shortLabel` (the compact
 * form pickers/segments use), then refresh the cache and bump the store so every
 * list, picker, header, and diagram re-renders with the new name. Works for
 * built-in and user circles alike — the label lives on the row, not the key, so
 * `people.circle` links stay intact. No-ops on web/no-db or an empty label.
 */
export async function renameCircle(key: string, label: string, now: number = Date.now()): Promise<void> {
  if (!db) return;
  const trimmed = label.trim();
  if (!trimmed) return;
  const shortLabel = trimmed.length > 12 ? trimmed.slice(0, 12) : trimmed;
  db.update(schema.circles)
    .set({ label: trimmed, shortLabel, updatedAt: now })
    .where(eq(schema.circles.key, key))
    .run();
  refresh();
  bumpVersion();
}

/** Persist a new days-between-reach-outs value for one circle (0 = never). */
export async function setCircleCadenceDays(key: string, days: number, now: number = Date.now()): Promise<void> {
  if (!db) return;
  const clamped = Math.max(0, Math.round(days));
  db.update(schema.circles)
    .set({ cadenceDays: clamped, updatedAt: now })
    .where(eq(schema.circles.key, key))
    .run();
  refresh();
  bumpVersion();
}

export type AddCircleInput = {
  label: string;
  color: string;
  tint?: string;
  cadenceDays: number;
  softLimit?: number;
  /** insert just after this circle key; null = innermost (front) */
  afterKey: string | null;
};

/**
 * Create a user-defined circle and slot it into the ordered axis. Re-sequences
 * every circle's position in one transaction so the new list stays dense and
 * the terminal group stays last, then refreshes the cache and bumps the store
 * so the new circle appears automatically everywhere circles are listed.
 * Returns the new circle's key, or undefined on web/no-db.
 */
export async function addCircle(input: AddCircleInput): Promise<string | undefined> {
  if (!db || !expoDb) return undefined;
  const label = input.label.trim();
  if (!label) return undefined;
  const now = Date.now();
  const key = makeCircleKey(now);
  const def: CircleDef = {
    key,
    label,
    shortLabel: label.length > 12 ? label.slice(0, 12) : label,
    position: 0, // re-sequenced below
    color: input.color,
    tint: input.tint ?? deriveTint(input.color),
    cadenceDays: Math.max(0, Math.round(input.cadenceDays)),
    softLimit: input.softLimit,
    isBuiltin: false,
    isTerminal: false,
  };

  const next = insertCircle(getCirclesSync(), def, input.afterKey);
  const database = db;
  expoDb.withTransactionSync(() => {
    // Upsert the new row, then repoint every position to the re-sequenced value.
    for (const d of next) {
      if (d.key === key) {
        // A newly created circle is itself an edit: stamp updatedAt = createdAt so
        // it propagates by last-write-wins on the next sync.
        database.insert(schema.circles).values(defToInsert(d, now, now)).run();
      } else {
        database
          .update(schema.circles)
          .set({ position: d.position })
          .where(eq(schema.circles.key, d.key))
          .run();
      }
    }
  });
  refresh();
  bumpVersion();
  return key;
}
