/// <reference types="jest" />

// Real crypto is used throughout (encrypt/sign/verify actually run) so the
// op build → verify → decrypt → apply pipeline is proven end to end. The DB and
// relay are mocked: `@/data/shared-circles` (store accessors) and the relay's
// network methods are jest.fn()s, and `@/data/repository` settings are backed by
// an in-memory map (used by crypto's identity + the pull throttle). The relay's
// pure `canonical*` helpers are kept real via requireActual.
const mockSettings = new Map<string, string>();
jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(async (key: string) => mockSettings.get(key)),
  setSetting: jest.fn(async (key: string, value: string) => {
    mockSettings.set(key, value);
  }),
}));

// The store + relay mocks create their jest.fns INSIDE the factory (rather than
// returning an external object) so they resolve correctly under babel's import
// hoisting; the tests reach them through the imported bindings below. The relay's
// pure `canonical*` helpers are kept real via requireActual.
jest.mock('@/data/shared-circles', () => ({
  getSharedCircle: jest.fn(),
  getOpCursor: jest.fn(),
  setOpCursor: jest.fn(),
  listSharedCircleMembers: jest.fn(),
  upsertSharedCircleMember: jest.fn(),
  getSharedCircleContribution: jest.fn(),
  upsertSharedCircleContribution: jest.fn(),
  // Pure id builder; keep the real 2→3-part prefixing so applyDecodedOp derives
  // the circle-scoped local row id.
  sharedContributionRowId: (sharedCircleId: string, wireId: string) =>
    `${sharedCircleId}:${wireId}`,
}));
jest.mock('@/lib/shared-circles/relay-client', () => ({
  ...jest.requireActual('@/lib/shared-circles/relay-client'),
  getMembers: jest.fn(),
  getOps: jest.fn(),
  postOps: jest.fn(),
}));
// The store version bump is a side effect `pullAndApply` fires when a pull
// actually writes a contribution, so the version-reactive board views refresh.
jest.mock('@/data/store', () => ({ bumpVersion: jest.fn() }));

/* eslint-disable import/first */
import nacl from 'tweetnacl';

import * as store from '@/data/shared-circles';
import { bumpVersion } from '@/data/store';
import {
  getOrCreateParticipantIdentity,
  participantIdFromPublicKey,
  toBase64,
} from '@/lib/shared-circles/crypto';
import * as relay from '@/lib/shared-circles/relay-client';
import type { RelayMember, RelayOp } from '@/lib/shared-circles/relay-client';

// Loose jest.Mock typing so tests can hand back partial fixtures without
// satisfying the full row/return types of each accessor.
const mockStore = store as unknown as Record<keyof typeof store, jest.Mock>;
const mockRelay = relay as unknown as {
  getMembers: jest.Mock;
  getOps: jest.Mock;
  postOps: jest.Mock;
};
import {
  applyDecodedOp,
  buildContributionOp,
  buildEvictionOp,
  contributorIdOf,
  diffRoster,
  isEvictionPayload,
  isTransientRejection,
  pullAndApply,
  refreshRoster,
  resolveContributionWrite,
  resetSharedCirclePullThrottleForTests,
  shouldPull,
  verifyAndDecodeOp,
  type ContributionOpPayload,
  type RosterMemberFields,
  type SigningIdentity,
} from './sync';

const circleKey = new Uint8Array(32).fill(7);
const circleKeyB64 = toBase64(circleKey);
const circleId = 'circle-1';

type TestIdentity = SigningIdentity & { publicKey: Uint8Array; member: RelayMember };

/**
 * This device's OWN relay member entry. `refreshRoster` refuses to trust a
 * roster the caller isn't in (a roster without us contradicts the relay having
 * just authenticated our signed read), so any mocked `getMembers` response that
 * should be treated as authoritative has to include us.
 */
async function selfMember(): Promise<RelayMember> {
  const identity = await getOrCreateParticipantIdentity();
  return { participantId: identity!.participantId, publicKey: toBase64(identity!.publicKey) };
}

function makeIdentity(): TestIdentity {
  const kp = nacl.sign.keyPair();
  const participantId = participantIdFromPublicKey(kp.publicKey);
  return {
    participantId,
    secretKey: kp.secretKey,
    publicKey: kp.publicKey,
    member: { participantId, publicKey: toBase64(kp.publicKey) },
  };
}

beforeEach(() => {
  mockSettings.clear();
  // The per-circle pull throttle is module state (no longer a `settings` row), so it survives
  // `clearAllMocks` and would otherwise make one test's pull throttle the next test's.
  resetSharedCirclePullThrottleForTests();
  jest.clearAllMocks();
});

describe('contributorIdOf', () => {
  it('should return the participant prefix of a namespaced id', () => {
    expect(contributorIdOf('p-alice:local-1')).toBe('p-alice');
  });

  it('should return the whole string when there is no separator', () => {
    expect(contributorIdOf('p-alice')).toBe('p-alice');
  });
});

describe('buildContributionOp + verifyAndDecodeOp roundtrip', () => {
  it('should build an op that verifies and decrypts back to the original fields', () => {
    const alice = makeIdentity();
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace Hopper', phone: '+16045551234', updatedAt: 100 },
      circleKey,
      alice,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [alice.member]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.decoded.contributorId).toBe(alice.participantId);
      expect(result.decoded.payload).toMatchObject({
        id: `${alice.participantId}:l1`,
        name: 'Grace Hopper',
        phone: '+16045551234',
        deleted: 0,
      });
    }
  });

  it('should not leak the author-only local person id into the op payload', () => {
    const alice = makeIdentity();
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace', updatedAt: 100 },
      circleKey,
      alice,
    );
    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [alice.member]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('contributorLocalPersonId' in result.decoded.payload).toBe(false);
    }
  });

  it('should carry a tombstone through the op', () => {
    const alice = makeIdentity();
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace', updatedAt: 100, deleted: true },
      circleKey,
      alice,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [alice.member]);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.decoded.payload.deleted).toBe(1);
  });

  it('should carry the shared avatar thumbnail through the op so the recipient gets a face', () => {
    const alice = makeIdentity();
    const thumb = 'data:image/jpeg;base64,AAAA';
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace', updatedAt: 100, photoThumb: thumb },
      circleKey,
      alice,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [alice.member]);

    const decodedThumb =
      result.ok && !isEvictionPayload(result.decoded.payload)
        ? result.decoded.payload.photoThumb
        : null;

    expect(decodedThumb).toBe(thumb);
  });
});

describe('verifyAndDecodeOp rejections', () => {
  it('should reject an op from an unknown member', () => {
    const alice = makeIdentity();
    const op = buildContributionOp(circleId, { localContribId: 'l1', name: 'Grace', updatedAt: 1 }, circleKey, alice);

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, []);

    expect(result).toEqual({ ok: false, reason: 'unknown-member' });
  });

  it('should reject an op whose signature does not match the claimed member', () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    // Alice signs, but the op claims to be from Bob (verified against Bob's key).
    const op = buildContributionOp(circleId, { localContribId: 'l1', name: 'Grace', updatedAt: 1 }, circleKey, alice);
    const forged: RelayOp = { seq: 1, ...op, contributorId: bob.participantId };

    const result = verifyAndDecodeOp(circleId, forged, circleKey, [bob.member]);

    expect(result).toEqual({ ok: false, reason: 'bad-signature' });
  });

  it('should reject an op that mutates a contribution owned by another participant', () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    // Bob validly signs, but the contribution id is namespaced to Alice — Bob
    // must not be able to edit Alice's row even with a valid signature.
    const payload: ContributionOpPayload = {
      id: `${alice.participantId}:l1`,
      name: 'Hijacked',
      updatedAt: 5,
      deleted: 0,
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { encryptPayload, signMessage } = require('@/lib/shared-circles/crypto');
    const ciphertext = encryptPayload(payload, circleKey) as string;
    // Bob signs the CORRECT op parts (binding his own contributorId + circleId),
    // so the signature is valid — the rejection is purely the ownership check.
    const sig = signMessage(
      relay.canonicalOp({ circleId, contributorId: bob.participantId, ciphertext }),
      bob.secretKey,
    ) as string;
    const op: RelayOp = { seq: 1, contributorId: bob.participantId, ciphertext, sig };

    const result = verifyAndDecodeOp(circleId, op, circleKey, [bob.member]);

    expect(result).toEqual({ ok: false, reason: 'contributor-mismatch' });
  });

  it('should reject an op that cannot be decrypted with the circle key', () => {
    const alice = makeIdentity();
    const op = buildContributionOp(circleId, { localContribId: 'l1', name: 'Grace', updatedAt: 1 }, circleKey, alice);
    const wrongKey = new Uint8Array(32).fill(9);

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, wrongKey, [alice.member]);

    expect(result).toEqual({ ok: false, reason: 'undecryptable' });
  });
});

describe('eviction ops', () => {
  it("should admit Bob's eviction of Alice's contribution, because the eviction is Bob's OWN row", () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    const op = buildEvictionOp(
      circleId,
      { localEvictionId: 'ev1', targetContributionId: `${alice.participantId}:l1`, updatedAt: 10 },
      circleKey,
      bob,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [bob.member]);

    expect(result.ok).toBe(true);
  });

  it("should decode the eviction's target so the visibility rule knows what to hide", () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    const op = buildEvictionOp(
      circleId,
      { localEvictionId: 'ev1', targetContributionId: `${alice.participantId}:l1`, updatedAt: 10 },
      circleKey,
      bob,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [bob.member]);
    const decodedTarget =
      result.ok && isEvictionPayload(result.decoded.payload)
        ? result.decoded.payload.targetContributionId
        : null;

    expect(decodedTarget).toBe(`${alice.participantId}:l1`);
  });

  it('should namespace the eviction id to its SIGNER, never to the target it names', () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    const op = buildEvictionOp(
      circleId,
      { localEvictionId: 'ev1', targetContributionId: `${alice.participantId}:l1`, updatedAt: 10 },
      circleKey,
      bob,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [bob.member]);
    const owner = result.ok ? contributorIdOf(result.decoded.payload.id) : null;

    expect(owner).toBe(bob.participantId);
  });

  it("should REJECT a forged eviction whose id claims another participant's namespace", () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    // Bob signs correctly, but mints the eviction under ALICE's prefix — the
    // exact bypass evictions must not open. The guard that rejects a forged
    // CONTRIBUTION must bite identically here, with no exception for the kind.
    const payload = {
      kind: 'eviction' as const,
      id: `${alice.participantId}:ev1`,
      targetContributionId: `${alice.participantId}:l1`,
      revoked: 0 as const,
      updatedAt: 10,
      name: '',
      deleted: 1 as const,
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { encryptPayload, signMessage } = require('@/lib/shared-circles/crypto');
    const ciphertext = encryptPayload(payload, circleKey) as string;
    const sig = signMessage(
      relay.canonicalOp({ circleId, contributorId: bob.participantId, ciphertext }),
      bob.secretKey,
    ) as string;
    const op: RelayOp = { seq: 1, contributorId: bob.participantId, ciphertext, sig };

    const result = verifyAndDecodeOp(circleId, op, circleKey, [bob.member]);

    expect(result).toEqual({ ok: false, reason: 'contributor-mismatch' });
  });

  it('should reject an eviction that names no target at all', () => {
    const bob = makeIdentity();
    const payload = {
      kind: 'eviction' as const,
      id: `${bob.participantId}:ev1`,
      revoked: 0 as const,
      updatedAt: 10,
      name: '',
      deleted: 1 as const,
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { encryptPayload, signMessage } = require('@/lib/shared-circles/crypto');
    const ciphertext = encryptPayload(payload, circleKey) as string;
    const sig = signMessage(
      relay.canonicalOp({ circleId, contributorId: bob.participantId, ciphertext }),
      bob.secretKey,
    ) as string;
    const op: RelayOp = { seq: 1, contributorId: bob.participantId, ciphertext, sig };

    const result = verifyAndDecodeOp(circleId, op, circleKey, [bob.member]);

    expect(result).toEqual({ ok: false, reason: 'undecryptable' });
  });

  it('should carry an inert already-tombstoned shape so a client predating evictions can skip it', () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    const op = buildEvictionOp(
      circleId,
      { localEvictionId: 'ev1', targetContributionId: `${alice.participantId}:l1`, updatedAt: 10 },
      circleKey,
      bob,
    );

    const result = verifyAndDecodeOp(circleId, { seq: 1, ...op }, circleKey, [bob.member]);
    const legacyView = result.ok
      ? { name: result.decoded.payload.name, deleted: result.decoded.payload.deleted }
      : null;

    expect(legacyView).toEqual({ name: '', deleted: 1 });
  });
});

describe('resolveContributionWrite (last-writer-wins)', () => {
  it('should apply when there is no existing row', () => {
    expect(resolveContributionWrite(null, { updatedAt: 1 })).toBe(true);
  });

  it('should apply a strictly newer write', () => {
    expect(resolveContributionWrite({ updatedAt: 100 }, { updatedAt: 101 })).toBe(true);
  });

  it('should reject an equal or older write', () => {
    expect(resolveContributionWrite({ updatedAt: 100 }, { updatedAt: 100 })).toBe(false);
    expect(resolveContributionWrite({ updatedAt: 100 }, { updatedAt: 99 })).toBe(false);
  });
});

describe('applyDecodedOp', () => {
  const alice = { participantId: 'p-alice' };
  const decoded = {
    contributorId: alice.participantId,
    payload: {
      id: 'p-alice:l1',
      name: 'Grace',
      phone: null,
      email: null,
      note: null,
      photoThumb: null,
      updatedAt: 100,
      deleted: 0 as const,
    },
  };

  it('should upsert when the op is newer', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue(null);

    const wrote = await applyDecodedOp('circle-1', decoded);

    expect(wrote).toBe(true);
    // WIRE payload id stays `p-alice:l1`; the LOCAL row is keyed circle-scoped.
    expect(mockStore.upsertSharedCircleContribution).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'circle-1:p-alice:l1', sharedCircleId: 'circle-1', updatedAt: 100 }),
    );
  });

  it('should persist the shared avatar thumbnail carried on the op', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue(null);
    const thumb = 'data:image/jpeg;base64,AAAA';

    await applyDecodedOp('circle-1', {
      contributorId: alice.participantId,
      payload: { ...decoded.payload, photoThumb: thumb },
    });

    expect(mockStore.upsertSharedCircleContribution).toHaveBeenCalledWith(
      expect.objectContaining({ photoThumb: thumb }),
    );
  });

  it('should key the local row per-circle so the same wire id in two circles is two rows', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue(null);

    await applyDecodedOp('circle-1', decoded);
    await applyDecodedOp('circle-2', decoded);

    const ids = mockStore.upsertSharedCircleContribution.mock.calls.map(
      ([row]) => (row as { id: string }).id,
    );

    expect(ids).toEqual(['circle-1:p-alice:l1', 'circle-2:p-alice:l1']);
  });

  it('should skip when an equal/older row already exists (LWW)', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue({ updatedAt: 100 });

    const wrote = await applyDecodedOp('circle-1', decoded);

    expect(wrote).toBe(false);
    expect(mockStore.upsertSharedCircleContribution).not.toHaveBeenCalled();
  });

  // DELAYED DELIVERY SAFETY: the outbox retries an unsent op indefinitely, so a
  // withdraw written offline can land an hour late. If its author has re-added
  // the contact in the meantime, the stale tombstone must LOSE — it can never
  // reach back and remove someone who is legitimately in the pool again.
  it('should let a late-landing stale withdraw lose to a newer re-add by the same author', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue({ updatedAt: 500, deleted: 0 });
    const staleWithdraw = {
      contributorId: alice.participantId,
      payload: { ...decoded.payload, updatedAt: 200, deleted: 1 as const },
    };

    const wrote = await applyDecodedOp('circle-1', staleWithdraw);

    expect(wrote).toBe(false);
    expect(mockStore.upsertSharedCircleContribution).not.toHaveBeenCalled();
  });

  // The outbox re-posts an op it never saw acked, so a peer can legitimately
  // receive the same op twice. Replays must write nothing (strict `>` LWW).
  it('should treat a replayed identical op as a no-op', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValueOnce(null);
    mockStore.getSharedCircleContribution.mockResolvedValueOnce({ updatedAt: 100 });

    const first = await applyDecodedOp('circle-1', decoded);
    const replay = await applyDecodedOp('circle-1', decoded);

    expect(first).toBe(true);
    expect(replay).toBe(false);
  });

  it('should carry the author’s re-add stamp so it can out-rank an earlier eviction everywhere', async () => {
    mockStore.getSharedCircleContribution.mockResolvedValue(null);

    await applyDecodedOp('circle-1', {
      contributorId: alice.participantId,
      payload: { ...decoded.payload, reAddedAt: 900 },
    });

    expect(mockStore.upsertSharedCircleContribution).toHaveBeenCalledWith(
      expect.objectContaining({ reAddedAt: 900 }),
    );
  });
});

describe('diffRoster', () => {
  const base: RosterMemberFields = {
    participantId: 'p-alice',
    publicKey: 'key-alice',
    displayName: 'Alice',
    role: 'owner',
    status: 'active',
    joinedAt: 10,
  };

  it('should report a member this device has never seen as discovered, and write them', () => {
    const diff = diffRoster([base], [{ participantId: 'p-bob', publicKey: 'key-bob', joinedAt: 20 }], 99);

    expect(diff.discovered).toEqual(['p-bob']);
    expect(diff.writes.map((w) => w.participantId)).toEqual(['p-bob']);
    expect(diff.writes[0].role).toBe('member');
  });

  it('should write NOTHING when the relay roster matches what we already hold', () => {
    // Load-bearing: `shared_circle_members` is a SYNCED table, so an unconditional
    // re-assert on every poll would dirty the device-sync gate on a cadence and put
    // the ~23.9MB snapshot pull back on a treadmill.
    const diff = diffRoster(
      [base],
      [{ participantId: 'p-alice', publicKey: 'key-alice', displayName: 'Alice', role: 'owner', joinedAt: 10 }],
      99,
    );

    expect(diff.writes).toEqual([]);
    expect(diff.discovered).toEqual([]);
  });

  it('should NOT churn a write when the relay omits joinedAt', () => {
    // Defaulting an absent `joinedAt` to `now` would differ on every refresh and
    // write forever — the same cadence-churn hazard, arrived at by accident.
    const diff = diffRoster(
      [base],
      [{ participantId: 'p-alice', publicKey: 'key-alice', displayName: 'Alice', role: 'owner' }],
      99,
    );

    expect(diff.writes).toEqual([]);
  });

  it('should write a known member whose fields genuinely drifted', () => {
    const diff = diffRoster(
      [base],
      [{ participantId: 'p-alice', publicKey: 'key-alice', displayName: 'Ada L.', role: 'owner', joinedAt: 10 }],
      99,
    );

    expect(diff.discovered).toEqual([]);
    expect(diff.writes).toHaveLength(1);
    expect(diff.writes[0].displayName).toBe('Ada L.');
  });

  it('should leave a locally-known member the relay no longer lists alone', () => {
    // The revoke path owns that teardown; silently deleting here would make an
    // ordinary poll destructive.
    const diff = diffRoster([base], [], 99);

    expect(diff.writes).toEqual([]);
    expect(diff.discovered).toEqual([]);
  });

  it('should ignore a relay row missing an id or a public key', () => {
    const diff = diffRoster([], [{ participantId: 'p-bob', publicKey: '' }], 99);

    expect(diff.writes).toEqual([]);
    expect(diff.discovered).toEqual([]);
  });
});

describe('isTransientRejection', () => {
  it('should hold only for unknown-member against a roster we could NOT refresh', () => {
    expect(isTransientRejection('unknown-member', false)).toBe(true);
  });

  it('should treat unknown-member as PERMANENT once the roster is authoritative', () => {
    // The relay's own final word: this contributor is not a member (ejected, or a
    // forged id). Holding the cursor for them would wedge the whole circle.
    expect(isTransientRejection('unknown-member', true)).toBe(false);
  });

  it('should never hold for a rejection that can never become valid', () => {
    for (const authoritative of [true, false]) {
      expect(isTransientRejection('bad-signature', authoritative)).toBe(false);
      expect(isTransientRejection('contributor-mismatch', authoritative)).toBe(false);
      expect(isTransientRejection('undecryptable', authoritative)).toBe(false);
    }
  });
});

describe('refreshRoster', () => {
  const signer = { participantId: 'p-me', sign: () => 'sig' };
  const meRow = {
    participantId: 'p-me',
    publicKey: 'key-me',
    displayName: 'Me',
    role: 'member' as const,
    status: 'active' as const,
    joinedAt: 1,
  };

  it('should fold a newly-joined member into the local roster and report them discovered', async () => {
    mockStore.listSharedCircleMembers.mockResolvedValue([meRow]);
    mockRelay.getMembers.mockResolvedValue([
      { participantId: 'p-me', publicKey: 'key-me', displayName: 'Me', role: 'member', joinedAt: 1 },
      { participantId: 'p-new', publicKey: 'key-new', displayName: 'New', role: 'member', joinedAt: 2 },
    ]);

    const result = await refreshRoster('circle-1', signer, 500);

    expect(result.authoritative).toBe(true);
    expect(result.discovered).toEqual(['p-new']);
    expect(mockStore.upsertSharedCircleMember).toHaveBeenCalledTimes(1);
    expect(mockStore.upsertSharedCircleMember).toHaveBeenCalledWith(
      expect.objectContaining({ sharedCircleId: 'circle-1', participantId: 'p-new' }),
    );
  });

  it('should fall back to the local roster, NOT authoritative, when the relay read fails', async () => {
    mockStore.listSharedCircleMembers.mockResolvedValue([meRow]);
    mockRelay.getMembers.mockResolvedValue(null);

    const result = await refreshRoster('circle-1', signer, 500);

    expect(result.authoritative).toBe(false);
    expect(result.members.map((m) => m.participantId)).toEqual(['p-me']);
    expect(mockStore.upsertSharedCircleMember).not.toHaveBeenCalled();
  });

  it('should refuse to trust a roster this device is not in', async () => {
    // The relay just authenticated our signed read, so a roster without us
    // contradicts itself. Trusting it would permanently skip every op in the log.
    mockStore.listSharedCircleMembers.mockResolvedValue([meRow]);
    mockRelay.getMembers.mockResolvedValue([
      { participantId: 'p-someone-else', publicKey: 'key-else', role: 'owner' },
    ]);

    const result = await refreshRoster('circle-1', signer, 500);

    expect(result.authoritative).toBe(false);
    expect(result.discovered).toEqual([]);
    expect(mockStore.upsertSharedCircleMember).not.toHaveBeenCalled();
  });

  it('should treat an empty roster as unusable rather than authoritative', async () => {
    mockStore.listSharedCircleMembers.mockResolvedValue([meRow]);
    mockRelay.getMembers.mockResolvedValue([]);

    const result = await refreshRoster('circle-1', signer, 500);

    expect(result.authoritative).toBe(false);
  });
});

describe('shouldPull', () => {
  it('should always allow a pull with no cursor', () => {
    expect(shouldPull(undefined, 1_000_000)).toBe(true);
  });

  it('should throttle within the window and allow after it', () => {
    expect(shouldPull(1_000_000, 1_000_000 + 1_000)).toBe(false);
    expect(shouldPull(1_000_000, 1_000_000 + 3 * 60 * 1000)).toBe(true);
  });
});

describe('pullAndApply orchestrator', () => {
  it('should verify, decrypt, apply valid ops and advance the cursor', async () => {
    const alice = makeIdentity();
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace', updatedAt: 100 },
      circleKey,
      alice,
    );

    mockStore.getSharedCircle.mockResolvedValue({
      id: 'circle-1',
      circleKey: circleKeyB64,
      myRole: 'member',
    });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: alice.participantId, publicKey: alice.member.publicKey, displayName: 'Alice', role: 'owner', status: 'active', joinedAt: 1 },
    ]);
    mockStore.getSharedCircleContribution.mockResolvedValue(null);
    mockStore.upsertSharedCircleContribution.mockResolvedValue(undefined);
    mockStore.setOpCursor.mockResolvedValue(undefined);
    mockRelay.getOps.mockResolvedValue({ ops: [{ seq: 1, ...op }], latest: 1 });

    const applied = await pullAndApply('circle-1');

    expect(applied).toBe(1);
    expect(mockStore.upsertSharedCircleContribution).toHaveBeenCalledTimes(1);
    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 1);
    // A pull that wrote a contribution bumps the store version so the pooled
    // roster + "Shared with …" indicator refresh WITHOUT an unrelated action.
    expect(bumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should skip a forged op but still advance the cursor past it', async () => {
    const alice = makeIdentity();
    const bob = makeIdentity();
    const op = buildContributionOp(circleId, { localContribId: 'l1', name: 'X', updatedAt: 1 }, circleKey, alice);
    const forged: RelayOp = { seq: 1, ...op, contributorId: bob.participantId };

    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'member' });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: bob.participantId, publicKey: bob.member.publicKey, displayName: 'Bob', role: 'member', status: 'active', joinedAt: 1 },
    ]);
    mockRelay.getOps.mockResolvedValue({ ops: [forged], latest: 1 });

    const applied = await pullAndApply('circle-1');

    expect(applied).toBe(0);
    expect(mockStore.upsertSharedCircleContribution).not.toHaveBeenCalled();
    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 1);
    // Nothing was written (only a forged op, skipped), so no re-render is needed:
    // advancing the cursor alone must NOT bump the version.
    expect(bumpVersion).not.toHaveBeenCalled();
  });

  it('should no-op when throttled within the window', async () => {
    // The throttle is in-memory now, so it is established by an actual first pull rather than by seeding a
    // settings row — which is the point of the change: no `settings` write, nothing to dirty the sync gate.
    await pullAndApply('circle-1');
    jest.clearAllMocks();

    const applied = await pullAndApply('circle-1');

    expect(applied).toBe(0);
    expect(mockRelay.getOps).not.toHaveBeenCalled();
  });

  it('should NOT write the throttle cursor to the synced settings table', async () => {
    // Regression guard for the digest-probe gate: this cursor stores a fresh `Date.now()` every window, so
    // as a `settings` row it advanced the user-data counter on every foreground and cost the next sync a
    // full snapshot pull. It must never come back.
    await pullAndApply('circle-1');

    const settingKeys = [...mockSettings.keys()].filter((k) => k.startsWith('shared_circle_last_pull'));

    expect(settingKeys).toEqual([]);
  });

  it('should no-op when the circle is unknown', async () => {
    mockStore.getSharedCircle.mockResolvedValue(null);

    const applied = await pullAndApply('circle-1');

    expect(applied).toBe(0);
    expect(mockRelay.getOps).not.toHaveBeenCalled();
  });

  it('should NOT skip the rest of the log when the relay returns a PARTIAL page', async () => {
    // Regression: `GET /ops` is paged (the relay caps a response at 500 ops), so
    // a backlog bigger than one page comes back with a last seq BELOW `latest`.
    // The cursor used to jump straight to `latest`, so every op in the gap was
    // never fetched again — a peer's contacts silently missing from the pool.
    // The cursor must stop at the last op we actually received.
    const alice = makeIdentity();
    const op = buildContributionOp(
      circleId,
      { localContribId: 'l1', name: 'Grace', updatedAt: 100 },
      circleKey,
      alice,
    );

    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'member' });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: alice.participantId, publicKey: alice.member.publicKey, displayName: 'Alice', role: 'owner', status: 'active', joinedAt: 1 },
    ]);
    mockStore.getSharedCircleContribution.mockResolvedValue(null);
    // One op delivered, but the relay says there are 700 in the log.
    mockRelay.getOps.mockResolvedValue({ ops: [{ seq: 1, ...op }], latest: 700 });

    await pullAndApply('circle-1');

    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 1);
  });

  it('should REWIND the cursor to 0 when the roster refresh meets a member for the first time', async () => {
    // The recovery path for a circle that ran with the one-way bug: this device
    // already pulled the new member's ops, rejected them as `unknown-member`, and
    // moved the cursor past them. Meeting them now is the signal to re-read.
    const alice = makeIdentity();
    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'owner' });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: alice.participantId, publicKey: alice.member.publicKey, displayName: 'Alice', role: 'owner', status: 'active', joinedAt: 1 },
    ]);
    mockRelay.getMembers.mockResolvedValue([
      await selfMember(),
      { participantId: alice.participantId, publicKey: alice.member.publicKey, role: 'owner', joinedAt: 1 },
      { participantId: 'p-new-joiner', publicKey: 'key-new', role: 'member', joinedAt: 2 },
    ]);
    mockRelay.getOps.mockResolvedValue({ ops: [], latest: 0 });

    await pullAndApply('circle-1');

    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 0);
    // …and the re-read starts from the rewound cursor, not the old high-water mark.
    expect(mockRelay.getOps).toHaveBeenCalledWith('circle-1', 0, expect.anything());
  });

  it('should HOLD the cursor at an unknown-member op while the roster is not authoritative', async () => {
    // A stale-roster miss is transient: passing over it would lose the op for
    // good, since the relay only ever serves ops ABOVE the cursor.
    const alice = makeIdentity();
    const stranger = makeIdentity();
    const known = buildContributionOp(circleId, { localContribId: 'l1', name: 'Grace', updatedAt: 100 }, circleKey, alice);
    const unknown = buildContributionOp(circleId, { localContribId: 'l2', name: 'Ida', updatedAt: 200 }, circleKey, stranger);

    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'member' });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: alice.participantId, publicKey: alice.member.publicKey, displayName: 'Alice', role: 'owner', status: 'active', joinedAt: 1 },
    ]);
    mockStore.getSharedCircleContribution.mockResolvedValue(null);
    mockRelay.getMembers.mockResolvedValue(null); // relay unreachable → roster stale
    mockRelay.getOps.mockResolvedValue({
      ops: [{ seq: 1, ...known }, { seq: 2, ...unknown }],
      latest: 2,
    });

    const applied = await pullAndApply('circle-1');

    // The verifiable op still lands, and the cursor stops just short of the held one.
    expect(applied).toBe(1);
    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 1);
    expect(mockStore.setOpCursor).not.toHaveBeenCalledWith('circle-1', 2);
  });

  it('should MOVE PAST an unknown-member op once an authoritative roster confirms the absence', async () => {
    // The wedge bound. Without this an ejected member's leftover op would freeze
    // the cursor forever and silently stop every later contribution from anyone.
    const alice = makeIdentity();
    const ejected = makeIdentity();
    const orphan = buildContributionOp(circleId, { localContribId: 'l9', name: 'Gone', updatedAt: 50 }, circleKey, ejected);

    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'member' });
    mockStore.getOpCursor.mockResolvedValue(0);
    mockStore.listSharedCircleMembers.mockResolvedValue([
      { participantId: alice.participantId, publicKey: alice.member.publicKey, displayName: 'Alice', role: 'owner', status: 'active', joinedAt: 1 },
    ]);
    mockRelay.getMembers.mockResolvedValue([
      await selfMember(),
      { participantId: alice.participantId, publicKey: alice.member.publicKey, role: 'owner', joinedAt: 1 },
    ]);
    mockRelay.getOps.mockResolvedValue({ ops: [{ seq: 7, ...orphan }], latest: 7 });

    const applied = await pullAndApply('circle-1');

    expect(applied).toBe(0);
    expect(mockStore.upsertSharedCircleContribution).not.toHaveBeenCalled();
    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 7);
  });

  it('should still advance to `latest` on an EMPTY page (server-side deletions leave no gap)', async () => {
    // Revoking a member DELETEs their ops, so `latest` can exceed every seq the
    // caller will ever see. With nothing received there is no gap to resume
    // into, and holding the cursor back would re-request the same empty range.
    mockStore.getSharedCircle.mockResolvedValue({ id: 'circle-1', circleKey: circleKeyB64, myRole: 'member' });
    mockStore.getOpCursor.mockResolvedValue(3);
    mockStore.listSharedCircleMembers.mockResolvedValue([]);
    mockRelay.getOps.mockResolvedValue({ ops: [], latest: 9 });

    await pullAndApply('circle-1');

    expect(mockStore.setOpCursor).toHaveBeenCalledWith('circle-1', 9);
  });
});
