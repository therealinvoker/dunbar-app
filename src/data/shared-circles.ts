/**
 * Repository accessors for the SHARED (pooled) circles feature — a deliberately
 * SEPARATE data path from the single-owner device sync. Nothing here is routed
 * through `db-merge.ts` / `sync-devices.ts`: shared circles have their own
 * tables, per-contributor namespaced ids, membership, and crypto.
 *
 * Every accessor mirrors the rest of the repository: it reads the drizzle `db`
 * from `@/data/db` and no-ops (returns empty / does nothing) when there is no
 * database (web export / no host DB), so callers can run unguarded.
 */

import { and, asc, eq, isNull, like } from 'drizzle-orm';

import { db } from '@/data/db';
import * as schema from '@/data/schema';
import type {
  SharedCircleContributionInsert,
  SharedCircleContributionRow,
  SharedCircleEvictionInsert,
  SharedCircleEvictionRow,
  SharedCircleInsert,
  SharedCircleMemberInsert,
  SharedCircleMemberRow,
  SharedCircleOutboxRow,
  SharedCircleRow,
} from '@/data/schema';

// --- Delete / un-share tombstone (id-keyed, sync-riding) --------------------

/** Settings-key prefix for the id-keyed shared-circle delete/un-share tombstone. */
const SHARED_CIRCLE_DELETED_PREFIX = 'shared_circle_deleted:';

/**
 * PURE: the grow-only `settings` tombstone key marking a shared circle DELETED /
 * UN-SHARED by its GLOBAL id — distinct from the localCircleKey-keyed
 * `shared_circle_for_tomb:<k>` un-share tomb (see `sharedCircleUnshareTombKey`),
 * which the board's shared↔personal badge merge keys off. PRESENCE of THIS key
 * authoritatively hides the circle everywhere it would be ENUMERATED by id — the
 * person-detail "Shared circles" picker, the board indicators, and the relay pull
 * scheduler ({@link listSharedCircles}) — so a relay-only `shared_circles` row
 * that lingers (delete never tore it down), is restored by a full-DB
 * preserve/merge from a peer that lacks the delete, or is kept warm by the relay,
 * can never resurface. Its VALUE is the epoch-ms delete time (grow-only), and it
 * rides the ordinary device-sync `settings` union — so the delete converges
 * across devices and stays authoritative OVER a bare (preserved) registry row.
 */
export const sharedCircleDeletedTombKey = (sharedCircleId: string): string =>
  `${SHARED_CIRCLE_DELETED_PREFIX}${sharedCircleId}`;

/**
 * Write (or advance) the grow-only delete/un-share tombstone for a shared circle
 * id (see {@link sharedCircleDeletedTombKey}), keeping the MAX of any existing
 * stamp and `now` so a stale/earlier tomb can never regress the delete time.
 * Written directly against `settings` (this module already reads that table for
 * {@link isSharedCircleMappedLocally}) so it stays free of a cycle back through
 * the repository/relay layer. Idempotent + DB-guarded.
 */
export async function markSharedCircleDeleted(
  sharedCircleId: string,
  now: number = Date.now(),
): Promise<void> {
  if (!db || !sharedCircleId) return;
  const key = sharedCircleDeletedTombKey(sharedCircleId);
  const existing = db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, key))
    .get();
  const prev = Number(existing?.value ?? '');
  const at = Number.isFinite(prev) ? Math.max(prev, now) : now;
  db.insert(schema.settings)
    .values({ key, value: String(at) })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: String(at) } })
    .run();
}

/** Whether a shared circle id carries a delete/un-share tombstone. DB-guarded → false. */
export async function isSharedCircleDeleted(sharedCircleId: string): Promise<boolean> {
  if (!db || !sharedCircleId) return false;
  const row = db
    .select({ key: schema.settings.key })
    .from(schema.settings)
    .where(eq(schema.settings.key, sharedCircleDeletedTombKey(sharedCircleId)))
    .get();
  return !!row;
}

/**
 * Clear a shared circle's delete tombstone — used ONLY when the user EXPLICITLY
 * re-joins (or re-creates) the circle, a newer, deliberate action that legitimately
 * revives it so the registry re-materializes and the picker/scheduler pick it back
 * up (mirrors how a newer edit revives a soft-deleted personal circle). DB-guarded no-op.
 */
export async function clearSharedCircleDeletedTomb(sharedCircleId: string): Promise<void> {
  if (!db || !sharedCircleId) return;
  db.delete(schema.settings)
    .where(eq(schema.settings.key, sharedCircleDeletedTombKey(sharedCircleId)))
    .run();
}

// --- Circles ---------------------------------------------------------------

/**
 * Create (or idempotently replace) a local shared-circle row. Keyed by the
 * global circle `id`, so re-running with the same id overwrites — handy when the
 * owner re-creates or a join re-materializes the circle locally.
 *
 * REFUSES to (re)materialize a row for a LOCALLY-tombstoned circle (see
 * {@link sharedCircleDeletedTombKey}): a deleted/un-shared circle must never be
 * resurrected by a stray create/sync path. An explicit re-join clears the tomb
 * first (see `joinSharedCircle`), so a deliberate rejoin still works.
 */
export async function createSharedCircle(input: SharedCircleInsert): Promise<void> {
  if (!db) return;
  const tomb = db
    .select({ key: schema.settings.key })
    .from(schema.settings)
    .where(eq(schema.settings.key, sharedCircleDeletedTombKey(input.id)))
    .get();
  if (tomb) return;
  db.insert(schema.sharedCircles)
    .values(input)
    .onConflictDoUpdate({
      target: schema.sharedCircles.id,
      set: {
        name: input.name,
        createdBy: input.createdBy,
        createdAt: input.createdAt,
        myRole: input.myRole,
        circleKey: input.circleKey,
        ...(input.opCursor !== undefined ? { opCursor: input.opCursor } : {}),
      },
    })
    .run();
}

/**
 * Every shared circle this device belongs to, EXCLUDING any carrying a delete /
 * un-share tombstone (see {@link sharedCircleDeletedTombKey}). This is the SINGLE
 * gate that keeps a deleted shared circle out of the person-detail picker AND
 * stops the pull scheduler from issuing `/ops` for it (both enumerate this list) —
 * even when the relay-only `shared_circles` row physically lingers (delete never
 * tore it down, or a full-DB replace from a peer restored it, or the relay keeps
 * it warm). The grow-only, sync-riding tombstone is authoritative over the bare
 * registry row. DB-guarded → [] with no database.
 */
export async function listSharedCircles(): Promise<SharedCircleRow[]> {
  if (!db) return [];
  const rows = db.select().from(schema.sharedCircles).all();
  if (rows.length === 0) return rows;
  const tombs = db
    .select({ key: schema.settings.key })
    .from(schema.settings)
    .where(like(schema.settings.key, `${SHARED_CIRCLE_DELETED_PREFIX}%`))
    .all();
  if (tombs.length === 0) return rows;
  const deleted = new Set(tombs.map((t) => t.key.slice(SHARED_CIRCLE_DELETED_PREFIX.length)));
  return rows.filter((r) => !deleted.has(r.id));
}

/**
 * Every shared-circle id with a RAW registry row — INCLUDING ids carrying a delete tombstone (unlike
 * {@link listSharedCircles}, which hides tombstoned circles). This is the "does a registry row exist at
 * all?" gate the orphan-contribution heal keys off (`pruneOrphanedSharedContributions`): a row's mere
 * presence, tombstoned or not, means its pooled contributions are NOT orphans (the ghost-mapping heal
 * owns tearing down a deleted circle's registry). DB-guarded → [].
 */
export async function listSharedCircleRegistryIds(): Promise<string[]> {
  if (!db) return [];
  return db.select({ id: schema.sharedCircles.id }).from(schema.sharedCircles).all().map((r) => r.id);
}

/**
 * The set of shared-circle ids that some NON-deleted local circle currently points at via a
 * `shared_circle_for:<localCircleKey>` mapping — i.e. genuinely-shared columns, even when their
 * relay-only registry hasn't materialized on this device yet ("Not on this device yet"). Used by the
 * orphan-contribution heal to protect such ids from pruning. A mapping under a SOFT-DELETED circle is
 * excluded (the `92edcca` ghost-mapping heal owns that teardown), so a contribution stranded under a
 * deleted circle's id stays prunable. Matches ONLY the `shared_circle_for:` mapping keys — the `_at` /
 * `_tomb` companions have `_` (not `:`) after `for`, so the `LIKE` never catches them. DB-guarded → [].
 */
export async function listLiveSharedCircleMappingTargets(): Promise<string[]> {
  return (await listLiveSharedCircleMappings()).map((m) => m.sharedCircleId);
}

/** One `shared_circle_for:<localCircleKey>` mapping under a NON-deleted local circle. */
export type LiveSharedCircleMapping = {
  /** the LOCAL circle key the mapping hangs off */
  circleKey: string;
  /** that local circle's display label — the only name available for a circle whose relay-only
   *  registry hasn't materialized here yet ("Not on this device yet") */
  label: string;
  /** the shared-circle id the local circle points at */
  sharedCircleId: string;
};

/**
 * Every live `shared_circle_for:<localCircleKey>` mapping paired with its local circle's LABEL —
 * the richer read behind {@link listLiveSharedCircleMappingTargets}. A mapping whose
 * `sharedCircleId` has no `shared_circles` registry row is the "Not on this device yet" case: the
 * column is genuinely shared (the mapping rode the device-sync settings triad) but this device
 * never JOINED the relay-only circle, so the only name we can show is the local circle's own.
 * Same gates as the targets read — NON-deleted local circles only, and ONLY the `shared_circle_for:`
 * keys (the `_at` / `_tomb` companions have `_` after `for`, so the `LIKE` never catches them).
 * DB-guarded → [].
 */
export async function listLiveSharedCircleMappings(): Promise<LiveSharedCircleMapping[]> {
  if (!db) return [];
  const liveCircles = new Map(
    db
      .select({ key: schema.circles.key, label: schema.circles.label })
      .from(schema.circles)
      .where(isNull(schema.circles.deletedAt))
      .all()
      .map((r) => [r.key, r.label] as const),
  );
  const MAP_PREFIX = 'shared_circle_for:';
  const out: LiveSharedCircleMapping[] = [];
  for (const m of db
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(like(schema.settings.key, `${MAP_PREFIX}%`))
    .all()) {
    const circleKey = m.key.slice(MAP_PREFIX.length);
    if (!m.value || !liveCircles.has(circleKey)) continue;
    out.push({ circleKey, label: liveCircles.get(circleKey) ?? circleKey, sharedCircleId: m.value });
  }
  return out;
}

/** One shared circle by id, or `null` when unknown / no database. */
export async function getSharedCircle(id: string): Promise<SharedCircleRow | null> {
  if (!db) return null;
  const row = db.select().from(schema.sharedCircles).where(eq(schema.sharedCircles.id, id)).get();
  return row ?? null;
}

/**
 * Whether some LOCAL circle is mapped to this shared-circle id via a
 * `shared_circle_for:<k>` setting — i.e. this device knows the circle is SHARED
 * (the source of the "Shared" badge + board indicator) EVEN WHEN it holds no
 * local `shared_circles` registry row for it. That split is the normal state on
 * a device that received the shared↔personal status through the device-sync
 * settings triad but never JOINED the relay-only circle (the registry is
 * relay-only, so the row only materializes via an invite join or an owner
 * create). It lets the pooled-detail view tell "shared, just not synced to this
 * device yet" apart from a genuinely unknown circle, instead of dead-ending both
 * on "Circle not found".
 *
 * Matched by VALUE equality against the mapping's value (the shared-circle id),
 * then confirming the key is a `shared_circle_for:` mapping — NOT its `_at` /
 * `_tomb` companions, whose values are timestamps (see `sharedCircleMapKey`).
 * The prefix is intentionally inlined (not imported from `invite-link`) to keep
 * this data module free of a cycle back through the relay/lib layer.
 * DB-guarded: `false` when there is no database or no id.
 */
export async function isSharedCircleMappedLocally(sharedCircleId: string): Promise<boolean> {
  if (!db || !sharedCircleId) return false;
  const rows = db
    .select({ key: schema.settings.key })
    .from(schema.settings)
    .where(eq(schema.settings.value, sharedCircleId))
    .all();
  return rows.some((r) => r.key.startsWith('shared_circle_for:'));
}

/**
 * Remove ALL local relay/registry state for one shared circle — its
 * `shared_circles` registry row (holding the content key + `myRole`), every
 * `shared_circle_members` row, and every `shared_circle_contributions` row. This
 * is the LOCAL teardown a user-initiated "Stop sharing" performs once the circle
 * reverts to a plain personal circle: with the row gone, `listSharedCircles`
 * stops returning it, so the pull scheduler + per-person "Shared circles" links
 * no longer treat this device as a participant. Contributions/members are deleted
 * FIRST so no child row is ever left dangling. Idempotent + DB-guarded: a no-op
 * (nothing to delete) when the id is unknown or there is no database, never a
 * throw. It does NOT touch the `settings` triad — the un-share writer owns that.
 */
export async function deleteSharedCircleLocal(id: string): Promise<void> {
  if (!db) return;
  db.delete(schema.sharedCircleContributions)
    .where(eq(schema.sharedCircleContributions.sharedCircleId, id))
    .run();
  db.delete(schema.sharedCircleEvictions)
    .where(eq(schema.sharedCircleEvictions.sharedCircleId, id))
    .run();
  db.delete(schema.sharedCircleMembers)
    .where(eq(schema.sharedCircleMembers.sharedCircleId, id))
    .run();
  db.delete(schema.sharedCircles).where(eq(schema.sharedCircles.id, id)).run();
  // Nothing left to publish for a circle this device has torn down: the registry row that holds the
  // content key is gone, so every queued op for it is permanently unsendable.
  db.delete(schema.sharedCircleOutbox)
    .where(eq(schema.sharedCircleOutbox.sharedCircleId, id))
    .run();
  // Drop the per-device consumption watermark too, so a later re-join re-pulls the whole op log from 0
  // (the registry row is gone, so there is nothing left to key a stale cursor to).
  db.delete(schema.sharedCircleOpCursors)
    .where(eq(schema.sharedCircleOpCursors.sharedCircleId, id))
    .run();
}

/**
 * The last-applied relay op `seq` for a circle (0 when unknown / no database).
 *
 * Read from the dedicated per-device {@link schema.sharedCircleOpCursors} bookkeeping table (see below).
 * FALLS BACK to the legacy `shared_circles.op_cursor` COLUMN when this circle has no cursor row yet — so a
 * device UPGRADING to the split table keeps its watermark seamlessly (no needless full op-log re-pull) and
 * a circle freshly ADOPTED via merge (which writes the registry row with `op_cursor = 0`) still reads 0 and
 * re-pulls the whole log, exactly as before. The first {@link setOpCursor} then writes the new table and
 * this fallback is never consulted for that circle again.
 */
export async function getOpCursor(sharedCircleId: string): Promise<number> {
  if (!db) return 0;
  const cursorRow = db
    .select({ opCursor: schema.sharedCircleOpCursors.opCursor })
    .from(schema.sharedCircleOpCursors)
    .where(eq(schema.sharedCircleOpCursors.sharedCircleId, sharedCircleId))
    .get();
  if (cursorRow) return cursorRow.opCursor;
  // Legacy fallback: the watermark used to live on the synced registry row.
  const legacy = db
    .select({ opCursor: schema.sharedCircles.opCursor })
    .from(schema.sharedCircles)
    .where(eq(schema.sharedCircles.id, sharedCircleId))
    .get();
  return legacy?.opCursor ?? 0;
}

/**
 * Advance (or set) the last-applied relay op `seq` for a circle.
 *
 * The op cursor is a PER-DEVICE relay-consumption watermark: it advances on the foreground relay poll's
 * own schedule (`lib/shared-circles/sync.ts` {@link pullAndApply}, once per joined circle whenever the
 * relay's high-water mark has moved — even when every pulled op was the device's own echo or was skipped),
 * and it never needs to cross to the paired desktop (each device keeps its own).
 *
 * It is written to its OWN bookkeeping table, {@link schema.sharedCircleOpCursors}, NOT to the synced
 * `shared_circles` registry. That separation is the durable fix for the residual "phantom +N on an idle
 * foreground": the store's change listener classifies a write by TABLE NAME (the only thing the native
 * change hook reports), and this table is in `BOOKKEEPING_TABLES`, so its write NEVER advances the
 * user-data counter the paired call-home reads to gate its cheap `/sync-digest.json` probe — regardless of
 * whether iOS delivers the change event inline or a tick late. The earlier fix bracketed a
 * `shared_circles` column write in `runWhileApplyingSyncSnapshot` (commit eb0de81), but that relied on the
 * async-delivery suppression CREDIT, which a late-delivered event outlasted once the credit's grace had
 * drained — so every ~3-minute poll still bumped the counter by N (one per joined circle) and re-pulled the
 * whole ~23.9MB snapshot. A GENUINE shared-circle edit — a rename, a membership change — is written to the
 * `shared_circles` / `shared_circle_members` tables, which are NOT bookkeeping, and still counts.
 */
export async function setOpCursor(sharedCircleId: string, seq: number): Promise<void> {
  if (!db) return;
  db.insert(schema.sharedCircleOpCursors)
    .values({ sharedCircleId, opCursor: seq })
    .onConflictDoUpdate({
      target: schema.sharedCircleOpCursors.sharedCircleId,
      set: { opCursor: seq },
    })
    .run();
}

// --- Members ---------------------------------------------------------------

/**
 * Insert or update a circle member, keyed by the deterministic composite id
 * `<sharedCircleId>:<participantId>` so re-observing a member (e.g. on every
 * `getMembers` pull) is idempotent and simply refreshes their mutable fields.
 */
export async function upsertSharedCircleMember(
  input: Omit<SharedCircleMemberInsert, 'id'> & { id?: string },
): Promise<void> {
  if (!db) return;
  const id = input.id ?? `${input.sharedCircleId}:${input.participantId}`;
  const values: SharedCircleMemberInsert = { ...input, id };
  db.insert(schema.sharedCircleMembers)
    .values(values)
    .onConflictDoUpdate({
      target: schema.sharedCircleMembers.id,
      set: {
        displayName: values.displayName ?? '',
        publicKey: values.publicKey,
        role: values.role,
        status: values.status ?? 'active',
        joinedAt: values.joinedAt,
      },
    })
    .run();
}

/**
 * Remove ONE member's local row (e.g. after the owner revokes them on the
 * relay). Idempotent + DB-guarded. Contributions are removed separately via
 * {@link deleteSharedCircleContributionsByContributor} so both the roster and
 * the pooled contacts of a revoked member disappear locally.
 */
export async function deleteSharedCircleMember(
  sharedCircleId: string,
  participantId: string,
): Promise<void> {
  if (!db) return;
  db.delete(schema.sharedCircleMembers)
    .where(
      and(
        eq(schema.sharedCircleMembers.sharedCircleId, sharedCircleId),
        eq(schema.sharedCircleMembers.participantId, participantId),
      ),
    )
    .run();
}

/**
 * HARD-delete every contribution a given participant made to a circle — the
 * local half of a member revoke (the relay drops their ops; this drops their
 * pooled contacts on the revoking owner's device so they stop appearing). Unlike
 * a withdraw (which tombstones the contributor's OWN rows for LWW convergence),
 * this removes ANOTHER member's rows outright, since a revoked member is gone
 * from the pool entirely. Idempotent + DB-guarded.
 */
export async function deleteSharedCircleContributionsByContributor(
  sharedCircleId: string,
  contributorId: string,
): Promise<void> {
  if (!db) return;
  db.delete(schema.sharedCircleContributions)
    .where(
      and(
        eq(schema.sharedCircleContributions.sharedCircleId, sharedCircleId),
        eq(schema.sharedCircleContributions.contributorId, contributorId),
      ),
    )
    .run();
}

/** Every member of a circle, in join order. */
export async function listSharedCircleMembers(
  sharedCircleId: string,
): Promise<SharedCircleMemberRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.sharedCircleMembers)
    .where(eq(schema.sharedCircleMembers.sharedCircleId, sharedCircleId))
    .orderBy(asc(schema.sharedCircleMembers.joinedAt))
    .all();
}

// --- Contributions (the pooled contacts) -----------------------------------

/**
 * PURE: build the LOCAL storage key for a contribution row. The relay op
 * identity stays the per-circle `<participantId>:<localContribId>` wire id
 * (`wireContributionId`); the LOCAL row id prefixes it with the circle so the
 * SAME person can be contributed to MANY shared circles as distinct rows
 * (Case B). Format: `<sharedCircleId>:<participantId>:<localContribId>`.
 *
 * `sharedCircleId` (a base62 token) and `participantId` (a base64url pubkey)
 * never contain a `:`, so the parts stay unambiguously recoverable — see
 * {@link localContribIdOf}.
 */
export function sharedContributionRowId(
  sharedCircleId: string,
  wireContributionId: string,
): string {
  return `${sharedCircleId}:${wireContributionId}`;
}

/**
 * PURE: extract the contributor's own `localContribId` from a contribution row
 * id. Handles both the circle-scoped `<circle>:<pid>:<local…>` form (3rd part
 * onward) and the legacy per-participant `<pid>:<local…>` form (2nd part
 * onward). Splitting off only the leading colon-free parts recovers a
 * `localContribId` that itself contains colons.
 */
export function localContribIdOf(rowId: string): string {
  const parts = rowId.split(':');
  if (parts.length >= 3) return parts.slice(2).join(':');
  return parts.slice(1).join(':');
}

/**
 * Insert or update a pooled contribution, keyed by its circle-scoped
 * `<sharedCircleId>:<participantId>:<localContribId>` id. Callers upstream MUST
 * enforce that only the row's own `contributorId` may mutate it (see `sync.ts`);
 * this accessor is the low-level write and does not re-check ownership.
 */
export async function upsertSharedCircleContribution(
  input: SharedCircleContributionInsert,
): Promise<void> {
  if (!db) return;
  db.insert(schema.sharedCircleContributions)
    .values(input)
    .onConflictDoUpdate({
      target: schema.sharedCircleContributions.id,
      set: {
        sharedCircleId: input.sharedCircleId,
        contributorId: input.contributorId,
        name: input.name,
        phone: input.phone ?? null,
        email: input.email ?? null,
        note: input.note ?? null,
        photoThumb: input.photoThumb ?? null,
        updatedAt: input.updatedAt,
        deleted: input.deleted ?? 0,
        contributorLocalPersonId: input.contributorLocalPersonId ?? null,
        reAddedAt: input.reAddedAt ?? null,
      },
    })
    .run();
}

/**
 * All contributions in a circle. By default LIVE rows only (tombstones hidden,
 * as the pooled display should show); pass `{ includeDeleted: true }` to include
 * withdrawn rows (e.g. for the sync layer's convergence bookkeeping).
 */
export async function listSharedCircleContributions(
  sharedCircleId: string,
  opts: { includeDeleted?: boolean } = {},
): Promise<SharedCircleContributionRow[]> {
  if (!db) return [];
  const where = opts.includeDeleted
    ? eq(schema.sharedCircleContributions.sharedCircleId, sharedCircleId)
    : and(
        eq(schema.sharedCircleContributions.sharedCircleId, sharedCircleId),
        eq(schema.sharedCircleContributions.deleted, 0),
      );
  return db
    .select()
    .from(schema.sharedCircleContributions)
    .where(where)
    .orderBy(asc(schema.sharedCircleContributions.name))
    .all();
}

/**
 * Every LIVE (non-tombstoned) contribution across ALL circles, regardless of which circle it belongs
 * to. The orphan-contribution heal ({@link pruneOrphanedSharedContributions}) scans these once and
 * partitions them against the live registry/mapping ids, so it can find rows stranded under a
 * shared-circle id that no longer exists anywhere. DB-guarded → [].
 */
export async function listLiveSharedContributions(): Promise<SharedCircleContributionRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.sharedCircleContributions)
    .where(eq(schema.sharedCircleContributions.deleted, 0))
    .all();
}

/**
 * One contribution by its circle-scoped identity, or `null`. Callers pass the
 * `sharedCircleId` plus the per-circle wire id (`<participantId>:<localContribId>`);
 * the lookup key is derived via {@link sharedContributionRowId}, so the SAME
 * person in two shared circles resolves to two distinct rows.
 */
export async function getSharedCircleContribution(
  sharedCircleId: string,
  wireContributionId: string,
): Promise<SharedCircleContributionRow | null> {
  if (!db) return null;
  const id = sharedContributionRowId(sharedCircleId, wireContributionId);
  const row = db
    .select()
    .from(schema.sharedCircleContributions)
    .where(eq(schema.sharedCircleContributions.id, id))
    .get();
  return row ?? null;
}

/** One contribution by its circle-scoped LOCAL row id, or `null`. DB-guarded. */
export async function getSharedCircleContributionByRowId(
  rowId: string,
): Promise<SharedCircleContributionRow | null> {
  if (!db) return null;
  const row = db
    .select()
    .from(schema.sharedCircleContributions)
    .where(eq(schema.sharedCircleContributions.id, rowId))
    .get();
  return row ?? null;
}

// --- Evictions (removals of ANOTHER member's pooled contact) ---------------

/**
 * Insert or update an eviction, keyed by its circle-scoped
 * `<sharedCircleId>:<evictorParticipantId>:<uuid>` id. As with
 * {@link upsertSharedCircleContribution}, the ownership rule (only the evictor's
 * own signed ops may mutate their eviction) is enforced upstream in `sync.ts`;
 * this accessor is the low-level write.
 */
export async function upsertSharedCircleEviction(
  input: SharedCircleEvictionInsert,
): Promise<void> {
  if (!db) return;
  db.insert(schema.sharedCircleEvictions)
    .values(input)
    .onConflictDoUpdate({
      target: schema.sharedCircleEvictions.id,
      set: {
        sharedCircleId: input.sharedCircleId,
        contributorId: input.contributorId,
        targetContributionId: input.targetContributionId,
        updatedAt: input.updatedAt,
        revoked: input.revoked ?? 0,
      },
    })
    .run();
}

/**
 * Every eviction row in a circle, INCLUDING revoked (un-evicted) ones — the
 * caller needs both to decide visibility, and a revoked row is exactly what
 * records that a removal happened and was undone. DB-guarded → [].
 */
export async function listSharedCircleEvictions(
  sharedCircleId: string,
): Promise<SharedCircleEvictionRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.sharedCircleEvictions)
    .where(eq(schema.sharedCircleEvictions.sharedCircleId, sharedCircleId))
    .orderBy(asc(schema.sharedCircleEvictions.updatedAt))
    .all();
}

/**
 * One eviction by its WIRE id (`<evictorParticipantId>:<uuid>`) within a circle,
 * or `null`. Mirrors {@link getSharedCircleContribution}: the caller holds the
 * wire id from an op payload and the circle-scoped row key is derived here.
 */
export async function getSharedCircleEviction(
  sharedCircleId: string,
  wireEvictionId: string,
): Promise<SharedCircleEvictionRow | null> {
  return getSharedCircleEvictionByRowId(sharedContributionRowId(sharedCircleId, wireEvictionId));
}

/** One eviction by its circle-scoped LOCAL row id, or `null`. DB-guarded. */
export async function getSharedCircleEvictionByRowId(
  rowId: string,
): Promise<SharedCircleEvictionRow | null> {
  if (!db) return null;
  const row = db
    .select()
    .from(schema.sharedCircleEvictions)
    .where(eq(schema.sharedCircleEvictions.id, rowId))
    .get();
  return row ?? null;
}

// --- Outbox (unacknowledged relay ops) -------------------------------------

/** Which store an outbox entry's `subjectId` points into. */
export type OutboxKind = 'contribution' | 'eviction';

/** PURE: the deterministic outbox id for a subject, so repeated edits coalesce onto one entry. */
export function outboxEntryId(kind: OutboxKind, subjectId: string): string {
  return `${kind}:${subjectId}`;
}

/**
 * Record that a locally-committed op still owes the relay a successful publish.
 * Idempotent per subject (see {@link outboxEntryId}): re-enqueuing the same
 * subject REPLACES the pending entry's `updatedAt` rather than adding a second
 * one, so N offline edits cost one send of the final state. `createdAt` is kept
 * from the FIRST enqueue so the flush can drain oldest-first.
 */
export async function enqueueSharedCircleOp(input: {
  sharedCircleId: string;
  kind: OutboxKind;
  subjectId: string;
  updatedAt: number;
  now?: number;
}): Promise<void> {
  if (!db) return;
  const now = input.now ?? Date.now();
  db.insert(schema.sharedCircleOutbox)
    .values({
      id: outboxEntryId(input.kind, input.subjectId),
      sharedCircleId: input.sharedCircleId,
      kind: input.kind,
      subjectId: input.subjectId,
      updatedAt: input.updatedAt,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: schema.sharedCircleOutbox.id,
      set: { updatedAt: input.updatedAt },
    })
    .run();
}

/** Every op still awaiting a relay ack for one circle, oldest enqueue first. DB-guarded → []. */
export async function listSharedCircleOutbox(
  sharedCircleId: string,
): Promise<SharedCircleOutboxRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.sharedCircleOutbox)
    .where(eq(schema.sharedCircleOutbox.sharedCircleId, sharedCircleId))
    .orderBy(asc(schema.sharedCircleOutbox.createdAt))
    .all();
}

/**
 * Clear an outbox entry once the relay has ACKED the state that was actually
 * sent. Conditional on `updatedAt` so an edit made WHILE the publish was in
 * flight is never dropped: that edit re-enqueued the same id with a newer
 * stamp, this delete matches nothing, and the newer state goes out on the next
 * flush. Idempotent + DB-guarded.
 */
export async function clearSharedCircleOutboxEntry(
  id: string,
  publishedUpdatedAt: number,
): Promise<void> {
  if (!db) return;
  db.delete(schema.sharedCircleOutbox)
    .where(
      and(
        eq(schema.sharedCircleOutbox.id, id),
        eq(schema.sharedCircleOutbox.updatedAt, publishedUpdatedAt),
      ),
    )
    .run();
}

/**
 * Drop an outbox entry outright — for an op that can NEVER be published (its
 * subject row or its circle registry is gone), which would otherwise sit at the
 * head of the queue forever. Idempotent + DB-guarded.
 */
export async function dropSharedCircleOutboxEntry(id: string): Promise<void> {
  if (!db) return;
  db.delete(schema.sharedCircleOutbox).where(eq(schema.sharedCircleOutbox.id, id)).run();
}
