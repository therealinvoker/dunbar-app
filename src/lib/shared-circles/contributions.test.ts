/// <reference types="jest" />
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockUpsert = jest.fn();
const mockGet = jest.fn();
const mockGetCircle = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  upsertSharedCircleContribution: (...args: unknown[]) => mockUpsert(...args),
  getSharedCircleContribution: (...args: unknown[]) => mockGet(...args),
  getSharedCircle: (...args: unknown[]) => mockGetCircle(...args),
  sharedContributionRowId: (sharedCircleId: string, wireId: string) =>
    `${sharedCircleId}:${wireId}`,
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...args: unknown[]) => mockGetIdentity(...args),
}));

const mockPublish = jest.fn();
jest.mock('@/lib/shared-circles/sync', () => ({
  publishContributionChange: (...args: unknown[]) => mockPublish(...args),
}));

// The store-version bump is the reactivity the board + indicators + pooled view
// subscribe to; it is the exact mechanism a shared add/withdraw was missing, so
// it is asserted rather than stubbed away silently.
const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: (...args: unknown[]) => mockBumpVersion(...args),
}));

import {
  buildConsentedContribution,
  type ContributionConsent,
  saveSharedContribution,
  withdrawSharedContribution,
} from './contributions';

const source = {
  localContribId: 'p1',
  name: 'Sam Rivera',
  phone: '+1 555 111 2222',
  email: 'sam@example.com',
  note: 'Met at the conference',
};

const NOW = 1_700_000_000_000;

describe('buildConsentedContribution', () => {
  it('should include only the consented fields and null out the rest', () => {
    const consent: ContributionConsent = { name: true, phone: true, email: false, note: false };

    const change = buildConsentedContribution(source, consent, NOW);

    expect(change).not.toBeNull();
    expect(change?.name).toBe('Sam Rivera');
    expect(change?.phone).toBe('+1 555 111 2222');
    expect(change?.email).toBeNull();
    expect(change?.note).toBeNull();
    expect(change?.updatedAt).toBe(NOW);
    expect(change?.deleted).toBe(false);
  });

  it('should share nothing but the name when only name is consented', () => {
    const consent: ContributionConsent = { name: true, phone: false, email: false, note: false };

    const change = buildConsentedContribution(source, consent, NOW);

    expect(change?.name).toBe('Sam Rivera');
    expect(change?.phone).toBeNull();
    expect(change?.email).toBeNull();
    expect(change?.note).toBeNull();
  });

  it('should return null when name consent is off', () => {
    const consent: ContributionConsent = { name: false, phone: true, email: true, note: true };

    const change = buildConsentedContribution(source, consent, NOW);

    expect(change).toBeNull();
  });

  it('should return null when the name is empty even if consented', () => {
    const consent: ContributionConsent = { name: true, phone: true, email: true, note: true };

    const change = buildConsentedContribution({ ...source, name: '   ' }, consent, NOW);

    expect(change).toBeNull();
  });

  it('should null a consented-but-empty field rather than emit an empty string', () => {
    const consent: ContributionConsent = { name: true, phone: true, email: true, note: true };

    const change = buildConsentedContribution({ ...source, phone: '', email: null }, consent, NOW);

    expect(change?.phone).toBeNull();
    expect(change?.email).toBeNull();
    expect(change?.note).toBe('Met at the conference');
  });

  it('should carry the inline avatar thumbnail alongside the shared fields', () => {
    const consent: ContributionConsent = { name: true, phone: true, email: true, note: true };
    const thumb = 'data:image/jpeg;base64,AAAA';

    const change = buildConsentedContribution({ ...source, photoThumb: thumb }, consent, NOW);

    expect(change?.photoThumb).toBe(thumb);
  });

  it('should null an empty/absent avatar rather than emit an empty string', () => {
    const consent: ContributionConsent = { name: true, phone: false, email: false, note: false };

    const withEmpty = buildConsentedContribution({ ...source, photoThumb: '  ' }, consent, NOW);
    const withNone = buildConsentedContribution(source, consent, NOW);

    expect(withEmpty?.photoThumb).toBeNull();
    expect(withNone?.photoThumb).toBeNull();
  });

  // PRIVACY: a contribution carries ONLY name/phone/email/note + the avatar and
  // the sync/bookkeeping fields — NEVER conversations or touchpoints. Assert the
  // exact key set so a future field addition can't silently start pooling them.
  it('should never include conversation or touchpoint fields in the built change', () => {
    const consent: ContributionConsent = { name: true, phone: true, email: true, note: true };

    const change = buildConsentedContribution(
      { ...source, photoThumb: 'data:image/jpeg;base64,AAAA' },
      consent,
      NOW,
    );

    expect(Object.keys(change ?? {}).sort()).toEqual(
      ['deleted', 'email', 'localContribId', 'name', 'note', 'phone', 'photoThumb', 'updatedAt'].sort(),
    );
    const asRecord = change as unknown as Record<string, unknown>;
    expect(asRecord.conversations).toBeUndefined();
    expect(asRecord.touchpoints).toBeUndefined();
    expect(asRecord.lastContactAt).toBeUndefined();
  });
});

describe('saveSharedContribution', () => {
  beforeEach(() => {
    mockUpsert.mockReset().mockResolvedValue(undefined);
    mockGet.mockReset().mockResolvedValue(null);
    // A registered shared circle exists by default so the orphan guard passes;
    // the orphan-specific tests below override this to `null`.
    mockGetCircle.mockReset().mockResolvedValue({ id: 'circle-1', circleKey: 'k', myRole: 'owner' });
    mockPublish.mockReset().mockResolvedValue(1);
    mockBumpVersion.mockReset();
    mockGetIdentity.mockReset().mockResolvedValue({
      participantId: 'pid-abc',
      publicKey: new Uint8Array(),
      secretKey: new Uint8Array(),
    });
  });

  it('should write a namespaced local row with only the consented fields and publish it', async () => {
    const change = buildConsentedContribution(
      source,
      { name: true, phone: true, email: false, note: false },
      NOW,
    );

    const ok = await saveSharedContribution('circle-1', change!);

    expect(ok).toBe(true);
    const [row] = mockUpsert.mock.calls[0] as [Record<string, unknown>];
    // Circle-scoped local id (Case B): `<circle>:<participantId>:<localContribId>`.
    expect(row.id).toBe('circle-1:pid-abc:p1');
    expect(row.contributorId).toBe('pid-abc');
    expect(row.contributorLocalPersonId).toBe('p1');
    expect(row.phone).toBe('+1 555 111 2222');
    expect(row.email).toBeNull();
    expect(row.note).toBeNull();
    expect(row.deleted).toBe(0);
    expect(mockPublish).toHaveBeenCalledWith('circle-1', change);
  });

  it('should persist the shared avatar thumbnail on the local row', async () => {
    const thumb = 'data:image/jpeg;base64,AAAA';
    const change = buildConsentedContribution(
      { ...source, photoThumb: thumb },
      { name: true, phone: false, email: false, note: false },
      NOW,
    );

    await saveSharedContribution('circle-1', change!);

    const [row] = mockUpsert.mock.calls[0] as [Record<string, unknown>];
    expect(row.photoThumb).toBe(thumb);
  });

  it('should bump the store version so subscribers (board, indicator, pooled view) re-render', async () => {
    const change = buildConsentedContribution(source, { name: true, phone: false, email: false, note: false }, NOW);

    await saveSharedContribution('circle-1', change!);

    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should no-op (no write, no publish, no version bump) when there is no device identity', async () => {
    mockGetIdentity.mockResolvedValue(null);
    const change = buildConsentedContribution(source, { name: true, phone: false, email: false, note: false }, NOW);

    const ok = await saveSharedContribution('circle-1', change!);

    expect(ok).toBe(false);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });

  // ORPHAN GUARD: without a local shared_circles registry row the contribution
  // could never be published (publishContributionChange no-ops on a missing
  // circle), so writing it would only mint a local row that shows in the pool
  // yet never reaches a peer — the exact "live contributions, empty registry"
  // gap that stopped a shared circle from ever propagating to the phone.
  it('should refuse to write a LIVE contribution when no shared circle registry row exists', async () => {
    mockGetCircle.mockResolvedValue(null);
    const change = buildConsentedContribution(source, { name: true, phone: false, email: false, note: false }, NOW);

    const ok = await saveSharedContribution('circle-1', change!);

    expect(ok).toBe(false);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });

  // A tombstone must still land even after the registry is gone so a user can
  // clear an EXISTING orphan card from the pool (the publish simply no-ops).
  it('should still write a tombstone (deleted) contribution when no registry row exists', async () => {
    mockGetCircle.mockResolvedValue(null);
    const change = buildConsentedContribution(source, { name: true, phone: false, email: false, note: false }, NOW);

    const ok = await saveSharedContribution('circle-1', { ...change!, deleted: true });

    expect(ok).toBe(true);
    const [row] = mockUpsert.mock.calls[0] as [Record<string, unknown>];
    expect(row.deleted).toBe(1);
    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });
});

describe('withdrawSharedContribution', () => {
  beforeEach(() => {
    mockUpsert.mockReset().mockResolvedValue(undefined);
    mockGet.mockReset().mockResolvedValue({ id: 'circle-1:pid-abc:p1', name: 'Sam Rivera' });
    mockPublish.mockReset().mockResolvedValue(2);
    mockBumpVersion.mockReset();
    mockGetIdentity.mockReset().mockResolvedValue({
      participantId: 'pid-abc',
      publicKey: new Uint8Array(),
      secretKey: new Uint8Array(),
    });
  });

  it('should tombstone the local row and publish a deleted op that wins by updatedAt', async () => {
    const ok = await withdrawSharedContribution('circle-1', 'p1', NOW);

    expect(ok).toBe(true);
    const [row] = mockUpsert.mock.calls[0] as [Record<string, unknown>];
    expect(row.id).toBe('circle-1:pid-abc:p1');
    expect(row.deleted).toBe(1);
    expect(row.phone).toBeNull();
    expect(row.email).toBeNull();
    expect(row.note).toBeNull();
    const [, change] = mockPublish.mock.calls[0] as [string, { deleted?: boolean; updatedAt: number }];
    expect(change.deleted).toBe(true);
    expect(change.updatedAt).toBe(NOW);
  });

  it('should scope the tombstone to the circle passed (Case B)', async () => {
    await withdrawSharedContribution('circle-2', 'p1', NOW);

    const [row] = mockUpsert.mock.calls[0] as [Record<string, unknown>];
    expect(row.id).toBe('circle-2:pid-abc:p1');
    expect(row.sharedCircleId).toBe('circle-2');
  });

  it('should bump the store version so the withdrawal refreshes subscribers', async () => {
    await withdrawSharedContribution('circle-1', 'p1', NOW);

    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });
});
