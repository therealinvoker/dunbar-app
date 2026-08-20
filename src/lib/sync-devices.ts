/**
 * "Sync devices" — orchestration that turns the pure {@link mergeDatabases} union into live-DB reads
 * and writes, plus the small pure helpers that decide what a merged snapshot must add/replace/remove
 * locally (kept pure so they're unit-testable without a database).
 *
 * The transport (LAN/QR pull + serve-back for convergence) lives in `db-handoff.ts` (native) and the
 * desktop shell; this module is the platform-agnostic glue between "bytes/JSON I have" and "the merged
 * union my local DB should hold". Because {@link mergeDatabases} is deterministic, applying the SAME
 * merged snapshot on both devices converges them to an identical database.
 */

import { eq } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';

import { refreshCirclesCache } from '@/data/circles';
import { db, expoDb } from '@/data/db';
import { withoutDeviceLocalSettings } from '@/data/device-local-settings';
import * as schema from '@/data/schema';
import type {
  CircleRow,
  ContactPointRow,
  PersonRow,
  PersonTagRow,
  RelationshipRow,
  SettingRow,
  SharedCircleMemberRow,
  SharedCircleRow,
  SuppressedIdentityRow,
  TouchpointRow,
} from '@/data/schema';
import { bumpVersion, runWhileApplyingSyncSnapshot } from '@/data/store';
import { orphanCirclePersonIds, TERMINAL_CIRCLE_KEY } from '@/lib/circles';
import type { DbSnapshot } from '@/lib/db-merge';
import { type PreparedClient, upsertRows } from '@/lib/snapshot-upsert';

/**
 * Current wire version of the sync-snapshot payload (bump on any shape change).
 *
 * v1 → v2: added the additive `relationships` table.
 * v2 → v3: added the additive `personTags` table.
 * v3 → v4: added the additive `sharedCircles` + `sharedCircleMembers` REGISTRY tables so
 * a shared circle held on one paired device AUTO-JOINS the other (key + roster carried
 * over the SAME trusted device-sync channel; same-user only). The envelope is
 * forward/back-compatible field-by-field ({@link parseSnapshotPayload} tolerates any
 * missing table), so each bump is INFORMATIONAL: an older peer simply sends no
 * `sharedCircles`/`sharedCircleMembers` and receives none — no crash, no data loss. A v4
 * peer merging an older peer's snapshot preserves its own local registry (the union
 * carries this device's rows). Kept in lockstep with the desktop mirror's
 * `SYNC_SNAPSHOT_VERSION`.
 */
export const SYNC_SNAPSHOT_VERSION = 4 as const;

/** The JSON envelope served at `GET /sync-snapshot.json` and parsed on the peer. */
export type SyncSnapshotPayload = { v: typeof SYNC_SNAPSHOT_VERSION } & DbSnapshot;

/**
 * Read the entire local database into a transport-agnostic {@link DbSnapshot}. Native reads the live
 * expo-sqlite DB; on desktop the same call reads the sql.js-backed DB through the bridge. Returns
 * empty arrays when no DB is open (web with no host client), so callers degrade gracefully.
 */
export function readLocalSnapshot(): DbSnapshot {
  if (!db) {
    return {
      people: [],
      suppressed: [],
      touchpoints: [],
      circles: [],
      settings: [],
      contactPoints: [],
      relationships: [],
      personTags: [],
      sharedCircles: [],
      sharedCircleMembers: [],
    };
  }
  return {
    people: db.select().from(schema.people).all(),
    suppressed: db.select().from(schema.suppressedIdentities).all(),
    touchpoints: db.select().from(schema.touchpoints).all(),
    circles: db.select().from(schema.circles).all(),
    settings: db.select().from(schema.settings).all(),
    contactPoints: db.select().from(schema.contactPoints).all(),
    relationships: db.select().from(schema.relationships).all(),
    personTags: db.select().from(schema.personTags).all(),
    // Relay-only REGISTRY carried for same-user AUTO-JOIN (key + roster). The pooled
    // `shared_circle_contributions` are still NOT snapshotted here — they ride the
    // full-DB path and the relay op-log the newly-joined device re-pulls.
    sharedCircles: db.select().from(schema.sharedCircles).all(),
    sharedCircleMembers: db.select().from(schema.sharedCircleMembers).all(),
  };
}

/** Wrap a snapshot in the versioned wire envelope. */
export function toSnapshotPayload(snapshot: DbSnapshot): SyncSnapshotPayload {
  return { v: SYNC_SNAPSHOT_VERSION, ...snapshot };
}

/**
 * Serialize the local DB to the `GET /sync-snapshot.json` body.
 *
 * The ONE place this device's `settings` rows leave it as JSON, and therefore the one place per-device
 * bookkeeping keys are dropped ({@link withoutDeviceLocalSettings}). Two things depend on that:
 *   • The peer hashes THIS body to decide "unchanged", so a cursor that advances every foreground (
 *     `info_requests_last_pull`) would otherwise move the digest on every pass and the probe could never
 *     hit — the row is not merely noise in the payload, it is what made the fast path unreachable.
 *   • The desktop's `hydrateFromBytes` replaces `settings` wholesale from the phone's bytes, so a cursor
 *     that crosses is also adopted, and the peer's own digest drifts to match ours.
 * Nothing is lost: `mergeSettings` resolves every one of these keys LOCAL-WINS, so the peer was already
 * contractually obliged to discard whatever we sent. The desktop applies the identical filter in
 * `readSnapshotJson` — the exclusion MUST be symmetric or the omitted rows read as a permanent one-sided
 * difference forever (see the module doc in `data/device-local-settings.ts`).
 *
 * Filtered HERE and not in {@link readLocalSnapshot}, because that snapshot is also the `local` side of the
 * merge and of `hasSnapshotDelta`, where it has to keep describing the database honestly.
 */
export function readLocalSnapshotJson(): string {
  const snapshot = readLocalSnapshot();
  return JSON.stringify(
    toSnapshotPayload({ ...snapshot, settings: withoutDeviceLocalSettings(snapshot.settings) }),
  );
}

/**
 * True when the PEER's snapshot differs from the merged union — i.e. the peer is missing something only
 * we can give it, so an upload is worth its cost. False means the peer already holds every row the union
 * has, which happens on the very common pass where the change came entirely FROM the peer: we pulled its
 * snapshot, the union equals it, and pushing our whole ~20MB database back would carry nothing it lacks.
 *
 * NOT the same question as {@link hasSnapshotDelta}, which asks whether applying the union changes OUR
 * database (the local delta that decides `auto-apply` vs `noop`). This asks the mirror-image question
 * about the peer, and it is compared on the WIRE VIEW of a snapshot, because two things would otherwise
 * make it answer "differs" on every single pass:
 *
 *   • DEVICE-LOCAL SETTINGS. The `remote` side was parsed from a body {@link readLocalSnapshotJson} (and
 *     the desktop's mirror of it) had already stripped of per-device bookkeeping keys, while `merged`
 *     is the union of that body with our UNFILTERED local snapshot — so the union always carries our own
 *     device-local rows, which the peer's copy structurally cannot have. Comparing the filtered view
 *     asks about the rows that actually cross the wire, which is the only difference an upload could fix.
 *   • ABSENT vs EMPTY tables. A peer predating an additive table sends no field at all, which
 *     {@link parseSnapshotPayload} normalises to `[]`; `tablesDiffer` already treats those alike.
 *
 * Deliberately covers EVERY table in the payload, `personTags` included. This predicate guards an
 * UPLOAD, so a table it forgets is a table whose local edits never reach the peer — a data-loss bug, not
 * a missed optimisation. `hasSnapshotDelta` now enumerates the same ten tables; the two lists are
 * mirrors and a new snapshot table belongs in both.
 */
export function peerNeedsOurSnapshot(remote: DbSnapshot, merged: DbSnapshot): boolean {
  const onWire = (snapshot: DbSnapshot): DbSnapshot => ({
    ...snapshot,
    settings: withoutDeviceLocalSettings(snapshot.settings),
  });
  return snapshotsDiffer(onWire(remote), onWire(merged));
}

/**
 * True when two snapshots differ in ANY table, comparing each by its natural key so row order never
 * matters (both sides come from independent `SELECT`s). Shares its per-table comparison shape with
 * `hasSnapshotDelta` but enumerates the full table list — see {@link peerNeedsOurSnapshot}.
 */
function snapshotsDiffer(a: DbSnapshot, b: DbSnapshot): boolean {
  return (
    tablesDiffer(a.people, b.people, (r) => r.id) ||
    tablesDiffer(a.suppressed, b.suppressed, (r) => r.key) ||
    tablesDiffer(a.touchpoints, b.touchpoints, (r) => r.id) ||
    tablesDiffer(a.circles, b.circles, (r) => r.key) ||
    tablesDiffer(a.settings, b.settings, (r) => r.key) ||
    tablesDiffer(a.contactPoints, b.contactPoints, (r) => r.id) ||
    tablesDiffer(a.relationships, b.relationships, (r) => r.id) ||
    tablesDiffer(a.personTags, b.personTags, (r) => r.id) ||
    tablesDiffer(a.sharedCircles, b.sharedCircles, (r) => r.id) ||
    tablesDiffer(a.sharedCircleMembers, b.sharedCircleMembers, (r) => r.id)
  );
}

/**
 * True when two same-keyed row lists differ in membership or in any row's content, order-independent in
 * BOTH senses: row order (both sides come from independent `SELECT`s) and column order within a row.
 * An absent list and an empty list are the same thing — an older peer simply omits the field.
 */
function tablesDiffer<T>(
  aRows: T[] | undefined,
  bRows: T[] | undefined,
  keyOf: (row: T) => string,
): boolean {
  const a = aRows ?? [];
  const b = bRows ?? [];
  if (a.length !== b.length) return true;
  const byKey = new Map<string, T>();
  for (const row of a) byKey.set(keyOf(row), row);
  for (const row of b) {
    const match = byKey.get(keyOf(row));
    if (match === undefined || rowsDiffer(match, row)) return true;
  }
  return false;
}

/**
 * Field-by-field comparison of two flat SQLite records (primitives + null only, which is what every
 * table in the payload holds), over the UNION of their columns.
 *
 * Deliberately NOT `JSON.stringify(a) !== JSON.stringify(b)`: one side of this comparison was produced
 * by `JSON.parse` of the peer's body and the other by the merge, so their key INSERTION order can differ
 * for rows that are semantically identical — and `JSON.stringify` is order-sensitive, which would report
 * every row as changed and make {@link peerNeedsOurSnapshot} answer "yes" on every pass.
 *
 * `null` and `undefined` compare EQUAL: both mean "no value" for a SQLite column, and they are the same
 * column seen from different sides of a JSON round-trip (`JSON.stringify` drops an `undefined` field,
 * so it comes back absent rather than null).
 */
function rowsDiffer(a: unknown, b: unknown): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const l = left[key];
    const r = right[key];
    if (l == null && r == null) continue;
    if (l !== r) return true;
  }
  return false;
}

/**
 * Parse a `/sync-snapshot.json` body into a {@link DbSnapshot}, tolerant of a missing/renamed field
 * (any absent table becomes an empty array). Throws only when the body isn't JSON at all, so a
 * genuinely broken transfer surfaces rather than silently merging nothing.
 */
export function parseSnapshotPayload(text: string): DbSnapshot {
  const json = JSON.parse(text) as Partial<SyncSnapshotPayload> | null;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    people: arr<PersonRow>(json?.people),
    suppressed: arr<SuppressedIdentityRow>(json?.suppressed),
    touchpoints: arr<TouchpointRow>(json?.touchpoints),
    circles: arr<CircleRow>(json?.circles),
    settings: arr<SettingRow>(json?.settings),
    // Absent from a peer predating the table → empty list (never crash the merge).
    contactPoints: arr<ContactPointRow>(json?.contactPoints),
    // Absent from a v1 peer predating the relationships table → empty list.
    relationships: arr<RelationshipRow>(json?.relationships),
    // Absent from a peer predating the person_tags table → empty list.
    personTags: arr<PersonTagRow>(json?.personTags),
    // Absent from a peer predating the shared-circle registry tables → empty list
    // (that peer simply has no auto-join state to hand over).
    sharedCircles: arr<SharedCircleRow>(json?.sharedCircles),
    sharedCircleMembers: arr<SharedCircleMemberRow>(json?.sharedCircleMembers),
  };
}

/**
 * The set of local rows a merged snapshot makes stale and must DELETE, isolated as a pure function so
 * the "apply is non-destructive to real data" guarantee is unit-testable. A person/touchpoint id is
 * removed only when it's absent from the merged union — which happens solely because it was ABSORBED
 * into a survivor during dedupe (its data lives on in the survivor), never because data was dropped.
 */
export function staleIds(localIds: readonly string[], mergedIds: readonly string[]): string[] {
  const keep = new Set(mergedIds);
  return localIds.filter((id) => !keep.has(id));
}

/**
 * The ids of people the merged registry strands in a dead circle. Re-exported from
 * the pure circle model (`@/lib/circles`) so the device-sync apply below and the
 * startup heal (`healOrphanedCircleMembers` in `@/data/circles`) enforce ONE rule —
 * importing it from here would otherwise cycle back through this module.
 */
export { orphanCirclePersonIds };

/**
 * Apply a merged snapshot to the live local DB so it exactly equals the union. Upserts every people /
 * suppressed / touchpoint / circle / setting row, then removes local people & touchpoints that were
 * absorbed during dedupe (see {@link staleIds}). Runs in a single transaction so a partial apply can
 * never leave a half-merged DB, and bumps the reactive store so the UI refreshes. No-op without a DB.
 */
export function applyMergedSnapshot(merged: DbSnapshot): void {
  if (!db || !expoDb) return;
  const database = db;
  // Capture the narrowed non-null client so the `runWhileApplyingSyncSnapshot` closure below keeps the
  // guard's narrowing (a mutable module binding widens back to `| null` inside a nested function).
  const liveDb = expoDb;
  const client = expoDb as unknown as PreparedClient;

  /**
   * Upsert a whole table through ONE prepared statement per column shape instead of rebuilding the
   * same SQL per row — the change that took a production-sized apply from ~6.9s of JS query-building
   * down to a fraction of it (see `snapshot-upsert.ts`). `fallback` is the ORIGINAL Drizzle call,
   * used verbatim if the generator can't faithfully reproduce a table's defaults, so behaviour is
   * identical either way and a future schema addition degrades instead of writing wrong data.
   */
  const upsertAll = <T extends Record<string, unknown>>(
    table: SQLiteTable,
    conflictColumnName: string,
    rows: readonly T[],
    fallback: (row: T) => void,
  ): void => {
    if (upsertRows(client, table, conflictColumnName, rows)) return;
    for (const row of rows) fallback(row);
  };

  const localPeopleIds = database.select({ id: schema.people.id }).from(schema.people).all().map((r) => r.id);
  const localTpIds = database.select({ id: schema.touchpoints.id }).from(schema.touchpoints).all().map((r) => r.id);
  const mergedContactPoints = merged.contactPoints ?? [];
  const localCpIds = database.select({ id: schema.contactPoints.id }).from(schema.contactPoints).all().map((r) => r.id);
  const mergedRelationships = merged.relationships ?? [];
  const localRelIds = database.select({ id: schema.relationships.id }).from(schema.relationships).all().map((r) => r.id);
  const mergedPersonTags = merged.personTags ?? [];
  const localTagIds = database.select({ id: schema.personTags.id }).from(schema.personTags).all().map((r) => r.id);
  // Shared-circle REGISTRY is UPSERT-only (never delete a row the peer lacks) so a circle
  // stays on the device that owns it — copy-not-move. The merge already dropped tombstoned
  // circles and reset a newly-adopted circle's opCursor to force a full relay re-pull.
  const mergedSharedCircles = merged.sharedCircles ?? [];
  const mergedSharedCircleMembers = merged.sharedCircleMembers ?? [];
  const peopleToDelete = staleIds(localPeopleIds, merged.people.map((p) => p.id));
  const tpToDelete = staleIds(localTpIds, merged.touchpoints.map((t) => t.id));
  const cpToDelete = staleIds(localCpIds, mergedContactPoints.map((cp) => cp.id));
  const relToDelete = staleIds(localRelIds, mergedRelationships.map((r) => r.id));
  const tagToDelete = staleIds(localTagIds, mergedPersonTags.map((t) => t.id));
  // People stranded by a circle that was deleted/tombstoned on the peer — repoint
  // them to the terminal (Network) group so no one references a dead circle key.
  const orphanIds = orphanCirclePersonIds(merged.people, merged.circles);
  // Shared-circle status is resolved by LWW in the merge (see mergeSettings): when an
  // un-share wins, the merged settings OMIT the `shared_circle_for:<k>` mapping (and its
  // `_at`). Additionally, `mergeDatabases` DROPS a `shared_circle_deleted:<id>` tomb it revived
  // (a circle a paired device is still actively sharing — see its revive logic), because that
  // grow-only, id-keyed tomb otherwise permanently vetoes auto-join and makes `listSharedCircles`
  // hide the just-adopted circle. The generic settings upsert never deletes, so remove any local
  // mapping / share-at / revived-delete-tomb row the merge dropped — otherwise the stale row would
  // survive and re-block the circle. A GENUINE delete tomb stays in the merged set (not revived),
  // so it's never pruned here; likewise the grow-only `_tomb` (un-share) keys are always carried.
  const mergedSettingKeys = new Set(merged.settings.map((s) => s.key));
  const staleSharedSettingKeys = database
    .select({ key: schema.settings.key })
    .from(schema.settings)
    .all()
    .map((r) => r.key)
    .filter(
      (k) =>
        (k.startsWith('shared_circle_for:') ||
          k.startsWith('shared_circle_for_at:') ||
          k.startsWith('shared_circle_deleted:')) &&
        !mergedSettingKeys.has(k),
    );

  // Exactly what the transaction below is about to write, tallied from the arrays it writes it FROM. The
  // suppression scope needs this number to bound how much counter movement the sync is allowed to
  // forgive itself for (`reseatMergedWatermark`), and it cannot get it from SQLite: a device applying a
  // snapshot this size reported a whole-session `total_changes()` contribution of 1, which starved that
  // bound to ~0 and pinned its digest watermark at 0 permanently. Counted here because this is the only
  // place that knows it — an upsert writes one row, a delete one row, an orphan repoint one row.
  const declaredRows =
    merged.people.length +
    merged.suppressed.length +
    merged.touchpoints.length +
    merged.circles.length +
    merged.settings.length +
    mergedContactPoints.length +
    mergedRelationships.length +
    mergedPersonTags.length +
    mergedSharedCircles.length +
    mergedSharedCircleMembers.length +
    peopleToDelete.length +
    tpToDelete.length +
    cpToDelete.length +
    relToDelete.length +
    tagToDelete.length +
    orphanIds.length +
    staleSharedSettingKeys.length;

  // This apply UPSERTS every user-data row to make the local DB equal the pulled union — even when the
  // merge already matches — so on a converged idle sync it still writes thousands of rows, each firing
  // the native change listener. Those writes are the sync's OWN rewrite, not a user edit, so they must
  // NOT advance the store's user-data version: bracketing the transaction with
  // `runWhileApplyingSyncSnapshot` keeps `getUserDataVersion()` stable across the apply, which is what
  // lets the paired call-home re-arm its digest probe on the very next pass instead of re-pulling the
  // whole ~23.9MB snapshot forever (see store.ts / paired-callhome.ts). Genuine user edits happen outside
  // this scope and still count. The scope covers this apply whether iOS delivers those thousands of
  // events inline or a tick after the transaction returns — it credits the rows it wrote, so a late
  // event spends a credit instead of counting as an edit (see `suppressionCredit` in store.ts).
  runWhileApplyingSyncSnapshot(() => {
    liveDb.withTransactionSync(() => {
      upsertAll(schema.people, 'id', merged.people, (p) =>
        database.insert(schema.people).values(p).onConflictDoUpdate({ target: schema.people.id, set: p }).run(),
      );
      upsertAll(schema.suppressedIdentities, 'key', merged.suppressed, (s) =>
        database
          .insert(schema.suppressedIdentities)
          .values(s)
          .onConflictDoUpdate({ target: schema.suppressedIdentities.key, set: s })
          .run(),
      );
      upsertAll(schema.touchpoints, 'id', merged.touchpoints, (t) =>
        database.insert(schema.touchpoints).values(t).onConflictDoUpdate({ target: schema.touchpoints.id, set: t }).run(),
      );
      // Upsert ALL circles INCLUDING tombstoned ones so a soft-delete persists locally
      // (and rides the next snapshot onward for convergence with a third device).
      upsertAll(schema.circles, 'key', merged.circles, (c) =>
        database.insert(schema.circles).values(c).onConflictDoUpdate({ target: schema.circles.key, set: c }).run(),
      );
      upsertAll(schema.settings, 'key', merged.settings, (s) =>
        database.insert(schema.settings).values(s).onConflictDoUpdate({ target: schema.settings.key, set: s }).run(),
      );
      upsertAll(schema.contactPoints, 'id', mergedContactPoints, (cp) =>
        database
          .insert(schema.contactPoints)
          .values(cp)
          .onConflictDoUpdate({ target: schema.contactPoints.id, set: cp })
          .run(),
      );
      upsertAll(schema.relationships, 'id', mergedRelationships, (rel) =>
        database
          .insert(schema.relationships)
          .values(rel)
          .onConflictDoUpdate({ target: schema.relationships.id, set: rel })
          .run(),
      );
      upsertAll(schema.personTags, 'id', mergedPersonTags, (pt) =>
        database
          .insert(schema.personTags)
          .values(pt)
          .onConflictDoUpdate({ target: schema.personTags.id, set: pt })
          .run(),
      );
      for (const id of peopleToDelete) {
        database.delete(schema.people).where(eq(schema.people.id, id)).run();
      }
      for (const id of tpToDelete) {
        database.delete(schema.touchpoints).where(eq(schema.touchpoints.id, id)).run();
      }
      for (const id of cpToDelete) {
        database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, id)).run();
      }
      for (const id of relToDelete) {
        database.delete(schema.relationships).where(eq(schema.relationships.id, id)).run();
      }
      for (const id of tagToDelete) {
        database.delete(schema.personTags).where(eq(schema.personTags.id, id)).run();
      }
      // AUTO-JOIN: adopt the peer's shared-circle registry + roster (key included). UPSERT-only
      // — a circle absent from the union is one only the OTHER device holds; deleting it here
      // would break copy-not-move. Local-wins on collision was already resolved in the merge, so
      // an existing local circle's row (and its per-device opCursor) is written back unchanged.
      upsertAll(schema.sharedCircles, 'id', mergedSharedCircles, (sc) =>
        database
          .insert(schema.sharedCircles)
          .values(sc)
          .onConflictDoUpdate({ target: schema.sharedCircles.id, set: sc })
          .run(),
      );
      upsertAll(schema.sharedCircleMembers, 'id', mergedSharedCircleMembers, (m) =>
        database
          .insert(schema.sharedCircleMembers)
          .values(m)
          .onConflictDoUpdate({ target: schema.sharedCircleMembers.id, set: m })
          .run(),
      );
      // Repoint orphaned members onto Network. Only the circle key changes — the
      // lock and `circleUpdatedAt` stamp are deliberately left as-is.
      for (const id of orphanIds) {
        database.update(schema.people).set({ circle: TERMINAL_CIRCLE_KEY }).where(eq(schema.people.id, id)).run();
      }
      // Drop the shared-circle mapping / revived-delete-tomb rows the merge dropped (see above).
      for (const key of staleSharedSettingKeys) {
        database.delete(schema.settings).where(eq(schema.settings.key, key)).run();
      }
    });
  }, declaredRows);

  // ORPHAN-PRUNE HEAL — runs AFTER the transaction above committed the auto-joined `shared_circles`
  // registry, so a circle just adopted from the peer already has a registry row and is NEVER pruned
  // (see pruneOrphanedSharedContributions's ordering guarantee). It tombstones only pooled contributions
  // whose circle id has no local registry AND is no live mapping target — rows that can never render or
  // be adopted. Lazy-required to dodge a sync-devices → shared-circles/relay/crypto import cycle and to
  // keep that stack off the module-init path. Fire-and-forget: the tombstone writes complete on this
  // tick and bump the store themselves; a heal hiccup must never fail the sync apply.
  const { pruneOrphanedSharedContributions } =
    require('@/lib/shared-circles/contributions') as typeof import('@/lib/shared-circles/contributions');
  void pruneOrphanedSharedContributions();

  // The circle registry is served to every consumer (board, pager, pickers, ring
  // order, cadence lookups, theme views) from an in-memory cache in `@/data/circles`
  // that only this module's writers normally refresh. The upserts above wrote circle
  // rows STRAIGHT to SQLite, so without this the cache keeps serving the PRE-sync
  // list: a circle deleted on the peer arrives correctly tombstoned in the DB and
  // still renders, on every subsequent sync, until the app is relaunched. Worse, the
  // stale rows are writable — `reorderCircles` would stamp a fresh `updatedAt` on a
  // tombstoned row and RESURRECT it on the next merge. Must run BEFORE `bumpVersion`
  // so subscribers re-read the refreshed list rather than the stale one.
  refreshCirclesCache();
  // Same hazard, wider blast radius: `settings` rides every snapshot, and the theme / name-order /
  // display-name / linked-contact / profile / self-person stores each cache their setting in a
  // module-level `let` hydrated once at startup, behind their OWN listener set rather than the DB
  // store. Without this they keep serving pre-sync values until the app is relaunched — and unlike the
  // circles list, nothing else would ever correct them. Lazy-required to keep the hooks graph off this
  // module's import path (same reason as the heal above), and like `refreshCirclesCache` it must run
  // BEFORE `bumpVersion` so subscribers re-read refreshed values.
  const { refreshCachesAfterSync } =
    require('@/lib/post-sync-refresh') as typeof import('@/lib/post-sync-refresh');
  refreshCachesAfterSync();
  bumpVersion();
}
