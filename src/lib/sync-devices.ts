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

import { db, expoDb } from '@/data/db';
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
import { bumpVersion } from '@/data/store';
import { TERMINAL_CIRCLE_KEY } from '@/lib/circles';
import type { DbSnapshot } from '@/lib/db-merge';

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

/** Serialize the local DB to the `GET /sync-snapshot.json` body. */
export function readLocalSnapshotJson(): string {
  return JSON.stringify(toSnapshotPayload(readLocalSnapshot()));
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
 * The ids of people who must be repointed to the terminal (Network) group because
 * the circle they sit in is genuinely gone. Isolated as a pure function so the
 * "apply repoints orphans to Network" guarantee is unit-testable. Callers set these
 * people's circle to the terminal key, keeping every other field (lock,
 * `circleUpdatedAt`) untouched. Deterministic: order follows `people`.
 *
 * A person is orphaned only when their `circle` key is:
 *   - ABSENT from the merged registry entirely (the circle row is simply gone), or
 *   - present-but-TOMBSTONED AND the person has no deliberate claim on it — i.e.
 *     NOT `circleLocked` and NO manual move (`circleUpdatedAt`) stamped AFTER the
 *     tombstone's `deletedAt`.
 *
 * A locked pin, or a manual move newer than the tombstone, means the user
 * deliberately (re)placed this person here, so they are NEVER orphaned — this
 * defends the same locked/newer move that {@link resolveCircleRegistry} revives
 * (the two stay consistent: with the revive, such a circle is already live, so this
 * branch rarely fires; it's kept as a belt-and-suspenders guard). A truly deleted
 * circle with only stale, unlocked referents still repoints exactly as before.
 */
export function orphanCirclePersonIds(
  people: readonly {
    id: string;
    circle: string;
    circleLocked?: number | null;
    circleUpdatedAt?: number | null;
  }[],
  circles: readonly { key: string; deletedAt: number | null }[],
): string[] {
  const deletedAtByKey = new Map(circles.map((c) => [c.key, c.deletedAt]));
  return people
    .filter((p) => {
      // Circle row is simply gone from the registry → genuinely orphaned.
      if (!deletedAtByKey.has(p.circle)) return true;
      const deletedAt = deletedAtByKey.get(p.circle) ?? null;
      // Live circle → keep the person where they are.
      if (deletedAt == null) return false;
      // Present-but-tombstoned: a locked pin or a move stamped after the tombstone is
      // a deliberate, newer placement — never orphan it.
      if (p.circleLocked === 1) return false;
      if (p.circleUpdatedAt != null && p.circleUpdatedAt > deletedAt) return false;
      // Truly deleted circle with only stale, unlocked referents → repoint to Network.
      return true;
    })
    .map((p) => p.id);
}

/**
 * Apply a merged snapshot to the live local DB so it exactly equals the union. Upserts every people /
 * suppressed / touchpoint / circle / setting row, then removes local people & touchpoints that were
 * absorbed during dedupe (see {@link staleIds}). Runs in a single transaction so a partial apply can
 * never leave a half-merged DB, and bumps the reactive store so the UI refreshes. No-op without a DB.
 */
export function applyMergedSnapshot(merged: DbSnapshot): void {
  if (!db || !expoDb) return;
  const database = db;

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

  expoDb.withTransactionSync(() => {
    for (const p of merged.people) {
      database.insert(schema.people).values(p).onConflictDoUpdate({ target: schema.people.id, set: p }).run();
    }
    for (const s of merged.suppressed) {
      database
        .insert(schema.suppressedIdentities)
        .values(s)
        .onConflictDoUpdate({ target: schema.suppressedIdentities.key, set: s })
        .run();
    }
    for (const t of merged.touchpoints) {
      database.insert(schema.touchpoints).values(t).onConflictDoUpdate({ target: schema.touchpoints.id, set: t }).run();
    }
    // Upsert ALL circles INCLUDING tombstoned ones so a soft-delete persists locally
    // (and rides the next snapshot onward for convergence with a third device).
    for (const c of merged.circles) {
      database.insert(schema.circles).values(c).onConflictDoUpdate({ target: schema.circles.key, set: c }).run();
    }
    for (const s of merged.settings) {
      database.insert(schema.settings).values(s).onConflictDoUpdate({ target: schema.settings.key, set: s }).run();
    }
    for (const cp of mergedContactPoints) {
      database
        .insert(schema.contactPoints)
        .values(cp)
        .onConflictDoUpdate({ target: schema.contactPoints.id, set: cp })
        .run();
    }
    for (const rel of mergedRelationships) {
      database
        .insert(schema.relationships)
        .values(rel)
        .onConflictDoUpdate({ target: schema.relationships.id, set: rel })
        .run();
    }
    for (const pt of mergedPersonTags) {
      database
        .insert(schema.personTags)
        .values(pt)
        .onConflictDoUpdate({ target: schema.personTags.id, set: pt })
        .run();
    }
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
    for (const sc of mergedSharedCircles) {
      database
        .insert(schema.sharedCircles)
        .values(sc)
        .onConflictDoUpdate({ target: schema.sharedCircles.id, set: sc })
        .run();
    }
    for (const m of mergedSharedCircleMembers) {
      database
        .insert(schema.sharedCircleMembers)
        .values(m)
        .onConflictDoUpdate({ target: schema.sharedCircleMembers.id, set: m })
        .run();
    }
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

  bumpVersion();
}
