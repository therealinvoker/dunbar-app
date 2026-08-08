/// <reference types="jest" />
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The outbox is backed by an in-memory table so the coalescing + conditional-clear
// semantics are exercised for real rather than asserted against a bare jest.fn.
const mockOutbox = new Map<string, Record<string, unknown>>();
const mockContributions = new Map<string, Record<string, unknown>>();
const mockCircles = new Map<string, Record<string, unknown>>();

jest.mock('@/data/shared-circles', () => ({
  getSharedCircle: jest.fn(async (id: string) => mockCircles.get(id) ?? null),
  getSharedCircleContributionByRowId: jest.fn(async (id: string) => mockContributions.get(id) ?? null),
  localContribIdOf: (rowId: string) => rowId.split(':').slice(2).join(':'),
  outboxEntryId: (kind: string, subjectId: string) => `${kind}:${subjectId}`,
  listSharedCircleOutbox: jest.fn(async (sharedCircleId: string) =>
    [...mockOutbox.values()]
      .filter((row) => row.sharedCircleId === sharedCircleId)
      .sort((a, b) => Number(a.createdAt) - Number(b.createdAt)),
  ),
  clearSharedCircleOutboxEntry: jest.fn(async (id: string, updatedAt: number) => {
    if (mockOutbox.get(id)?.updatedAt === updatedAt) mockOutbox.delete(id);
  }),
  dropSharedCircleOutboxEntry: jest.fn(async (id: string) => {
    mockOutbox.delete(id);
  }),
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...args: unknown[]) => mockGetIdentity(...args),
}));

const mockPublish = jest.fn();
jest.mock('@/lib/shared-circles/sync', () => ({
  publishContributionChange: (...args: unknown[]) => mockPublish(...args),
}));

/* eslint-disable import/first */
import { flushPendingOps } from './outbox';

const CIRCLE = 'circle1';
const ME = 'participant-me';
const NOW = 1_700_000_000_000;

/** Seed one of THIS device's contribution rows plus the outbox entry a local write would leave. */
function enqueueContribution(fields: {
  localContribId: string;
  name?: string;
  updatedAt: number;
  deleted?: 0 | 1;
  contributorId?: string;
  createdAt?: number;
}): string {
  const rowId = `${CIRCLE}:${fields.contributorId ?? ME}:${fields.localContribId}`;
  mockContributions.set(rowId, {
    id: rowId,
    sharedCircleId: CIRCLE,
    contributorId: fields.contributorId ?? ME,
    name: fields.name ?? 'Sam Rivera',
    phone: null,
    email: null,
    note: null,
    photoThumb: null,
    updatedAt: fields.updatedAt,
    deleted: fields.deleted ?? 0,
    contributorLocalPersonId: fields.localContribId,
    reAddedAt: null,
  });
  mockOutbox.set(`contribution:${rowId}`, {
    id: `contribution:${rowId}`,
    sharedCircleId: CIRCLE,
    kind: 'contribution',
    subjectId: rowId,
    updatedAt: fields.updatedAt,
    createdAt: fields.createdAt ?? NOW,
  });
  return rowId;
}

describe('flushPendingOps', () => {
  beforeEach(() => {
    mockOutbox.clear();
    mockContributions.clear();
    mockCircles.clear();
    mockCircles.set(CIRCLE, { id: CIRCLE, circleKey: 'key', name: 'Book club' });
    mockGetIdentity.mockReset().mockResolvedValue({ participantId: ME, secretKey: new Uint8Array(64) });
    mockPublish.mockReset().mockResolvedValue(7);
  });

  it('should publish a queued op and clear its entry once the relay acks a seq', async () => {
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW });

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockOutbox.size).toBe(0);
  });

  it('should KEEP the entry queued when the relay is dormant or unreachable', async () => {
    // The whole point of the outbox: a `null` from the best-effort publish used
    // to be silently discarded, so an offline withdraw never reached a peer.
    mockPublish.mockResolvedValue(null);
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW });

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(0);
    expect(mockOutbox.size).toBe(1);
  });

  it('should publish the queued op on a LATER pass once the relay answers', async () => {
    mockPublish.mockResolvedValueOnce(null).mockResolvedValueOnce(12);
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW });

    const offlinePass = await flushPendingOps(CIRCLE);
    const onlinePass = await flushPendingOps(CIRCLE);

    expect(offlinePass).toBe(0);
    expect(onlinePass).toBe(1);
    expect(mockOutbox.size).toBe(0);
  });

  it('should send the CURRENT row state, not the state captured at enqueue time', async () => {
    // Several offline edits coalesce onto one entry, so the single send that
    // eventually lands must carry the FINAL state — which is also what makes it
    // safe under last-writer-wins.
    const rowId = enqueueContribution({ localContribId: 'p1', name: 'Sam', updatedAt: NOW });
    mockContributions.set(rowId, { ...mockContributions.get(rowId), name: 'Sam Rivera', updatedAt: NOW + 2 });
    mockOutbox.set('contribution:' + rowId, {
      ...mockOutbox.get('contribution:' + rowId),
      updatedAt: NOW + 2,
    });

    await flushPendingOps(CIRCLE);

    const published = mockPublish.mock.calls[0][1];
    expect(published).toMatchObject({ name: 'Sam Rivera', updatedAt: NOW + 2 });
  });

  it('should NOT clear an entry that was re-enqueued by an edit made mid-flight', async () => {
    // The clear is conditional on the `updatedAt` actually published, so an edit
    // that lands between the send and the ack still owes the relay an op.
    const rowId = enqueueContribution({ localContribId: 'p1', updatedAt: NOW });
    mockPublish.mockImplementation(async () => {
      mockOutbox.set(`contribution:${rowId}`, {
        ...mockOutbox.get(`contribution:${rowId}`),
        updatedAt: NOW + 5,
      });
      return 9;
    });

    await flushPendingOps(CIRCLE);

    const remaining = mockOutbox.get(`contribution:${rowId}`);
    expect(remaining?.updatedAt).toBe(NOW + 5);
  });

  it('should drop an entry whose subject row no longer exists rather than wedge the queue', async () => {
    mockOutbox.set('contribution:gone', {
      id: 'contribution:gone',
      sharedCircleId: CIRCLE,
      kind: 'contribution',
      subjectId: 'gone',
      updatedAt: NOW,
      createdAt: NOW,
    });

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(0);
    expect(mockOutbox.size).toBe(0);
  });

  it('should drop every entry for a circle whose local registry is gone', async () => {
    // No registry row means no content key, so the op can never be encrypted —
    // permanently unpublishable, exactly like `saveSharedContribution`'s orphan guard.
    mockCircles.clear();
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW });

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(0);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('should refuse to re-publish a row this device does not own', async () => {
    // Re-signing a peer's contribution under our identity is exactly what the
    // ownership invariant forbids; such a row must never reach the relay.
    enqueueContribution({ localContribId: 'p9', updatedAt: NOW, contributorId: 'participant-peer' });

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(0);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('should stop the pass at the first transport failure instead of retrying every entry', async () => {
    // A dormant relay fails identically for all of them, so firing the rest only
    // buys N timed-out requests per tick. They stay queued for the next pass.
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW, createdAt: NOW });
    enqueueContribution({ localContribId: 'p2', updatedAt: NOW, createdAt: NOW + 1 });
    enqueueContribution({ localContribId: 'p3', updatedAt: NOW, createdAt: NOW + 2 });
    mockPublish.mockResolvedValueOnce(1).mockResolvedValueOnce(null);

    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(1);
    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(mockOutbox.size).toBe(2);
  });

  it('should carry a withdraw tombstone through as a deleted change', async () => {
    enqueueContribution({ localContribId: 'p1', updatedAt: NOW, deleted: 1 });

    await flushPendingOps(CIRCLE);

    const published = mockPublish.mock.calls[0][1];
    expect(published.deleted).toBe(true);
  });

  it('should issue no network at all when nothing is pending', async () => {
    const sent = await flushPendingOps(CIRCLE);

    expect(sent).toBe(0);
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
