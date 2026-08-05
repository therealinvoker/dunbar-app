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
  getSharedCircleContribution: jest.fn(),
  upsertSharedCircleContribution: jest.fn(),
  // Pure id builder; keep the real 2→3-part prefixing so applyDecodedOp derives
  // the circle-scoped local row id.
  sharedContributionRowId: (sharedCircleId: string, wireId: string) =>
    `${sharedCircleId}:${wireId}`,
}));
jest.mock('@/lib/shared-circles/relay-client', () => ({
  ...jest.requireActual('@/lib/shared-circles/relay-client'),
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
import { participantIdFromPublicKey, toBase64 } from '@/lib/shared-circles/crypto';
import * as relay from '@/lib/shared-circles/relay-client';
import type { RelayMember, RelayOp } from '@/lib/shared-circles/relay-client';

// Loose jest.Mock typing so tests can hand back partial fixtures without
// satisfying the full row/return types of each accessor.
const mockStore = store as unknown as Record<keyof typeof store, jest.Mock>;
const mockRelay = relay as unknown as { getOps: jest.Mock; postOps: jest.Mock };
import {
  applyDecodedOp,
  buildContributionOp,
  contributorIdOf,
  pullAndApply,
  resolveContributionWrite,
  resetSharedCirclePullThrottleForTests,
  shouldPull,
  verifyAndDecodeOp,
  type ContributionOpPayload,
  type SigningIdentity,
} from './sync';

const circleKey = new Uint8Array(32).fill(7);
const circleKeyB64 = toBase64(circleKey);
const circleId = 'circle-1';

type TestIdentity = SigningIdentity & { publicKey: Uint8Array; member: RelayMember };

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

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.decoded.payload.photoThumb).toBe(thumb);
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
});
