/**
 * The PURE half of evictions: the visibility rule that subtracts a peer's
 * removal from the pool, and the resurrection rule that stops a removal from
 * permanently barring the author from re-sharing that person.
 *
 * The write path (`evictSharedContribution`) is covered end-to-end against a
 * fake relay in `two-participant-convergence.test.ts`, where "disappears for
 * everyone" can actually be asserted.
 */

// The subject's WRITE path pulls in the database module (via `@/data/shared-circles`),
// which cannot open under Jest. These tests exercise only the PURE rules, so stub
// the store out entirely rather than stand a database up for functions that never
// touch one.
jest.mock('@/data/shared-circles', () => ({
  enqueueSharedCircleOp: jest.fn(),
  getSharedCircle: jest.fn(),
  getSharedCircleContribution: jest.fn(),
  listSharedCircleEvictions: jest.fn(async () => []),
  upsertSharedCircleEviction: jest.fn(),
  sharedContributionRowId: (circleId: string, wireId: string) => `${circleId}:${wireId}`,
}));
jest.mock('@/data/store', () => ({ bumpVersion: jest.fn() }));
jest.mock('@/lib/shared-circles/crypto', () => ({ getOrCreateParticipantIdentity: jest.fn() }));
jest.mock('@/lib/shared-circles/outbox', () => ({ flushPendingOps: jest.fn() }));

/* eslint-disable import/first */
import {
  buildEvictionIndex,
  findOwnEviction,
  isContributionEvicted,
  latestEvictionFor,
  newLocalEvictionId,
  type EvictionFacts,
} from './evictions';

const target = 'alice:p1';

const eviction = (over: Partial<EvictionFacts> = {}): EvictionFacts => ({
  contributorId: 'bob',
  targetContributionId: target,
  updatedAt: 100,
  revoked: 0,
  ...over,
});

describe('isContributionEvicted', () => {
  it('should treat a contribution with no evictions at all as visible', () => {
    const contribution = { wireId: target, reAddedAt: null };

    const evicted = isContributionEvicted(contribution, []);

    expect(evicted).toBe(false);
  });

  it('should hide a contribution a peer has evicted', () => {
    const contribution = { wireId: target, reAddedAt: null };

    const evicted = isContributionEvicted(contribution, [eviction()]);

    expect(evicted).toBe(true);
  });

  it('should ignore an eviction that names a DIFFERENT contribution', () => {
    const contribution = { wireId: target, reAddedAt: null };

    const evicted = isContributionEvicted(contribution, [
      eviction({ targetContributionId: 'alice:p2' }),
    ]);

    expect(evicted).toBe(false);
  });

  it('should restore visibility once the evictor revokes their eviction', () => {
    const contribution = { wireId: target, reAddedAt: null };

    const evicted = isContributionEvicted(contribution, [eviction({ revoked: 1 })]);

    expect(evicted).toBe(false);
  });

  it('should keep hiding a contribution while ANOTHER member still evicts it', () => {
    const contribution = { wireId: target, reAddedAt: null };

    const evicted = isContributionEvicted(contribution, [
      eviction({ contributorId: 'bob', revoked: 1 }),
      eviction({ contributorId: 'carol', revoked: 0 }),
    ]);

    expect(evicted).toBe(true);
  });

  it("should let the author's LATER deliberate re-add out-rank an eviction", () => {
    const contribution = { wireId: target, reAddedAt: 200 };

    const evicted = isContributionEvicted(contribution, [eviction({ updatedAt: 100 })]);

    expect(evicted).toBe(false);
  });

  it('should keep hiding a contribution whose re-add PREDATES the eviction (a plain edit is not a re-add)', () => {
    const contribution = { wireId: target, reAddedAt: 100 };

    const evicted = isContributionEvicted(contribution, [eviction({ updatedAt: 200 })]);

    expect(evicted).toBe(true);
  });

  it('should let an eviction made at the same instant as a re-add win, so removal is never lost to a tie', () => {
    const contribution = { wireId: target, reAddedAt: 100 };

    const evicted = isContributionEvicted(contribution, [eviction({ updatedAt: 100 })]);

    expect(evicted).toBe(false);
  });
});

describe('buildEvictionIndex', () => {
  it('should bucket evictions by the contribution they target', () => {
    const rows = [eviction(), eviction({ contributorId: 'carol' }), eviction({ targetContributionId: 'alice:p2' })];

    const index = buildEvictionIndex(rows);

    expect(index.get(target)).toHaveLength(2);
  });

  it('should leave a contribution nobody evicted out of the index entirely', () => {
    const index = buildEvictionIndex([eviction()]);

    const untouched = index.get('alice:p9');

    expect(untouched).toBeUndefined();
  });
});

describe('latestEvictionFor', () => {
  it('should report the most recent removal even after it was revoked, so a resurrection is observable', () => {
    const contribution = { wireId: target, reAddedAt: 500 };
    const rows = [eviction({ updatedAt: 100 }), eviction({ contributorId: 'carol', updatedAt: 300 })];

    const latest = latestEvictionFor(contribution, rows);

    expect(latest?.contributorId).toBe('carol');
  });

  it('should report nothing for a contact that has never been removed', () => {
    const contribution = { wireId: 'alice:p9', reAddedAt: null };

    const latest = latestEvictionFor(contribution, [eviction()]);

    expect(latest).toBeNull();
  });
});

describe('findOwnEviction', () => {
  const row = (id: string, contributorId: string, targetContributionId: string) => ({
    id,
    sharedCircleId: 'c1',
    contributorId,
    targetContributionId,
    updatedAt: 1,
    revoked: 0,
  });

  it('should find THIS participant\u2019s existing eviction so an evict/un-evict cycle reuses one row', () => {
    const rows = [row('c1:bob:ev1', 'bob', target), row('c1:carol:ev2', 'carol', target)];

    const own = findOwnEviction(rows, 'bob', target);

    expect(own?.id).toBe('c1:bob:ev1');
  });

  it("should not return another member's eviction of the same contribution", () => {
    const rows = [row('c1:carol:ev2', 'carol', target)];

    const own = findOwnEviction(rows, 'bob', target);

    expect(own).toBeNull();
  });
});

describe('newLocalEvictionId', () => {
  it('should mint distinct ids for two evictions made in the same millisecond', () => {
    const first = newLocalEvictionId(1000);
    const second = newLocalEvictionId(1000);

    const collided = first === second;

    expect(collided).toBe(false);
  });
});
