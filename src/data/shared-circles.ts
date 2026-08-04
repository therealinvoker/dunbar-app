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

import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/data/db';
import * as schema from '@/data/schema';
import type {
  SharedCircleContributionInsert,
  SharedCircleContributionRow,
  SharedCircleInsert,
  SharedCircleMemberInsert,
  SharedCircleMemberRow,
  SharedCircleRow,
} from '@/data/schema';

// --- Circles ---------------------------------------------------------------

/**
 * Create (or idempotently replace) a local shared-circle row. Keyed by the
 * global circle `id`, so re-running with the same id overwrites — handy when the
 * owner re-creates or a join re-materializes the circle locally.
 */
export async function createSharedCircle(input: SharedCircleInsert): Promise<void> {
  if (!db) return;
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

/** Every shared circle this device belongs to, most-recently-created first. */
export async function listSharedCircles(): Promise<SharedCircleRow[]> {
  if (!db) return [];
  return db.select().from(schema.sharedCircles).all();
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
  db.delete(schema.sharedCircleMembers)
    .where(eq(schema.sharedCircleMembers.sharedCircleId, id))
    .run();
  db.delete(schema.sharedCircles).where(eq(schema.sharedCircles.id, id)).run();
}

/** The last-applied relay op `seq` for a circle (0 when unknown / no database). */
export async function getOpCursor(sharedCircleId: string): Promise<number> {
  if (!db) return 0;
  const row = db
    .select({ opCursor: schema.sharedCircles.opCursor })
    .from(schema.sharedCircles)
    .where(eq(schema.sharedCircles.id, sharedCircleId))
    .get();
  return row?.opCursor ?? 0;
}

/** Advance (or set) the last-applied relay op `seq` for a circle. */
export async function setOpCursor(sharedCircleId: string, seq: number): Promise<void> {
  if (!db) return;
  db.update(schema.sharedCircles)
    .set({ opCursor: seq })
    .where(eq(schema.sharedCircles.id, sharedCircleId))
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
