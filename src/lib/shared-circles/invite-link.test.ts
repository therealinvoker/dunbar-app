/// <reference types="jest" />
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://thedunbar.app',
  isSharedCircleRelayConfigured: () => true,
}));

let tokenSeq = 0;
jest.mock('@/lib/info-request', () => ({
  generateFriendUpdateToken: () => `token${(tokenSeq += 1)}0000000000000000`,
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...args: unknown[]) => mockGetIdentity(...args),
  generateCircleKey: () => new Uint8Array(32).fill(7),
  fromBase64: (s: string) => new TextEncoder().encode(s),
  toBase64: (b: Uint8Array) => `b64(${b.length})`,
  signMessage: () => 'sig',
  wrapCircleKey: () => 'wrapped-key',
  unwrapCircleKey: (wrapped: string) => (wrapped === 'bad' ? null : new Uint8Array(32).fill(7)),
}));

const mockCreateCircle = jest.fn();
const mockInvite = jest.fn();
const mockGetInvite = jest.fn();
const mockJoinInvite = jest.fn();
const mockListInvites = jest.fn();
const mockRevokeInvite = jest.fn();
const mockRevokeMember = jest.fn();
jest.mock('@/lib/shared-circles/relay-client', () => ({
  createCircle: (...args: unknown[]) => mockCreateCircle(...args),
  invite: (...args: unknown[]) => mockInvite(...args),
  getInvite: (...args: unknown[]) => mockGetInvite(...args),
  joinInvite: (...args: unknown[]) => mockJoinInvite(...args),
  listInvites: (...args: unknown[]) => mockListInvites(...args),
  revokeInvite: (...args: unknown[]) => mockRevokeInvite(...args),
  revokeMember: (...args: unknown[]) => mockRevokeMember(...args),
}));

const mockCreateSharedCircle = jest.fn();
const mockGetSharedCircle = jest.fn();
const mockUpsertMember = jest.fn();
const mockDeleteSharedCircleLocal = jest.fn();
const mockDeleteContributionsByContributor = jest.fn();
const mockDeleteMember = jest.fn();
const mockMarkSharedCircleDeleted = jest.fn();
const mockClearSharedCircleDeletedTomb = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  createSharedCircle: (...args: unknown[]) => mockCreateSharedCircle(...args),
  getSharedCircle: (...args: unknown[]) => mockGetSharedCircle(...args),
  upsertSharedCircleMember: (...args: unknown[]) => mockUpsertMember(...args),
  deleteSharedCircleLocal: (...args: unknown[]) => mockDeleteSharedCircleLocal(...args),
  deleteSharedCircleContributionsByContributor: (...args: unknown[]) =>
    mockDeleteContributionsByContributor(...args),
  deleteSharedCircleMember: (...args: unknown[]) => mockDeleteMember(...args),
  markSharedCircleDeleted: (...args: unknown[]) => mockMarkSharedCircleDeleted(...args),
  clearSharedCircleDeletedTomb: (...args: unknown[]) => mockClearSharedCircleDeletedTomb(...args),
}));

const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
const mockDeleteSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  deleteSetting: (...args: unknown[]) => mockDeleteSetting(...args),
}));

const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: (...args: unknown[]) => mockBumpVersion(...args),
}));

/* eslint-disable import/first */
import {
  buildCircleInviteMessage,
  buildCircleInviteUrl,
  circleInviteSubject,
  createOwnedSharedCircle,
  detectInviteRecipient,
  ensureOwnedCircleRegistered,
  joinSharedCircle,
  listPendingInvites,
  mintCircleInvite,
  parseCircleInviteToken,
  revokeCircleInvite,
  revokeCircleMember,
  sharedCircleRelayRegisteredKey,
  stopSharingCircle,
} from './invite-link';

const IDENTITY = {
  participantId: 'me-pid',
  publicKey: new Uint8Array(32).fill(1),
  secretKey: new Uint8Array(64).fill(2),
};

describe('parseCircleInviteToken', () => {
  const TOKEN = 'AbC123def456GHI789jk';

  it('should parse a universal link path segment', () => {
    expect(parseCircleInviteToken(`https://thedunbar.app/circle-invite/${TOKEN}`)).toBe(TOKEN);
  });

  it('should parse the custom-scheme query form', () => {
    expect(parseCircleInviteToken(`dunbar://circle-invite?token=${TOKEN}`)).toBe(TOKEN);
  });

  it('should parse the dunbarapp custom-scheme query form', () => {
    expect(parseCircleInviteToken(`dunbarapp://circle-invite?token=${TOKEN}`)).toBe(TOKEN);
  });

  it('should parse the custom-scheme path form', () => {
    expect(parseCircleInviteToken(`dunbar://circle-invite/${TOKEN}`)).toBe(TOKEN);
  });

  it('should parse a bare in-app path with a trailing slash and hash', () => {
    expect(parseCircleInviteToken(`/circle-invite/${TOKEN}/#x`)).toBe(TOKEN);
  });

  it('should return null for an unrelated deep link', () => {
    expect(parseCircleInviteToken('https://thedunbar.app/friend-update/somethingelse00000')).toBeNull();
  });

  it('should return null for a malformed token', () => {
    expect(parseCircleInviteToken('https://thedunbar.app/circle-invite/short')).toBeNull();
  });

  it('should return null for a non-string / empty input', () => {
    expect(parseCircleInviteToken('')).toBeNull();
    expect(parseCircleInviteToken(undefined as unknown as string)).toBeNull();
  });
});

describe('buildCircleInviteMessage', () => {
  it('should invite the recipient to join and put the url on its own line', () => {
    const message = buildCircleInviteMessage('Inner', 'https://thedunbar.app/circle-invite/tok');

    expect(message).toBe(
      "I've created a group on Dunbar where we can share contacts. Please join and contribute here:\nhttps://thedunbar.app/circle-invite/tok",
    );
  });

  it('should use the same copy regardless of the circle label', () => {
    const message = buildCircleInviteMessage('   ', 'https://x/y');

    expect(message).toBe(
      "I've created a group on Dunbar where we can share contacts. Please join and contribute here:\nhttps://x/y",
    );
  });
});

describe('circleInviteSubject', () => {
  it('should build the email subject naming the circle', () => {
    expect(circleInviteSubject('Inner')).toBe('Join my "Inner" circle on Dunbar');
  });
});

describe('buildCircleInviteUrl', () => {
  it('should build the universal circle-invite link', () => {
    expect(buildCircleInviteUrl('tok')).toBe('https://thedunbar.app/circle-invite/tok');
  });
});

describe('detectInviteRecipient', () => {
  it('should classify a plain email as an email (normalized/lowercased)', () => {
    expect(detectInviteRecipient('  Alex@Example.COM ')).toEqual({
      kind: 'email',
      value: 'alex@example.com',
    });
  });

  it('should unwrap a display-name / bracketed email form', () => {
    expect(detectInviteRecipient('Alex <alex@example.com>')).toEqual({
      kind: 'email',
      value: 'alex@example.com',
    });
  });

  it('should REJECT an "@" value that is not a plausible email (never falls through to phone)', () => {
    expect(detectInviteRecipient('alex@')).toBeNull();
    expect(detectInviteRecipient('not-an-email@')).toBeNull();
  });

  it('should classify a phone number (cleaned, keeping a leading +)', () => {
    expect(detectInviteRecipient('+1 (555) 123-4567')).toEqual({
      kind: 'phone',
      value: '+15551234567',
    });
    expect(detectInviteRecipient('5551234567')).toEqual({ kind: 'phone', value: '5551234567' });
  });

  it('should reject a too-short phone (fewer than 7 digits) and blank input', () => {
    expect(detectInviteRecipient('12345')).toBeNull();
    expect(detectInviteRecipient('   ')).toBeNull();
    expect(detectInviteRecipient('')).toBeNull();
  });
});

describe('createOwnedSharedCircle', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockCreateSharedCircle.mockReset().mockResolvedValue(undefined);
    mockUpsertMember.mockReset().mockResolvedValue(undefined);
    mockCreateCircle.mockReset().mockResolvedValue(true);
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    tokenSeq = 0;
  });

  it('should record a relay-registered marker when the relay create succeeds', async () => {
    const created = await createOwnedSharedCircle('Book club', 'Ryan', 1000);

    expect(created?.relayPersisted).toBe(true);
    const [key, value] = mockSetSetting.mock.calls[0] as [string, string];
    expect(key).toBe(sharedCircleRelayRegisteredKey(created!.circleId));
    expect(value).toBe('1000');
  });

  it('should NOT record a relay-registered marker when the relay create fails', async () => {
    mockCreateCircle.mockResolvedValue(false);

    const created = await createOwnedSharedCircle('Book club', 'Ryan', 1000);

    expect(created?.relayPersisted).toBe(false);
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should persist a local owner circle + self-member and register on the relay', async () => {
    const created = await createOwnedSharedCircle('Book club', 'Ryan', 1000);

    expect(created).not.toBeNull();
    expect(created?.relayPersisted).toBe(true);
    const [circleRow] = mockCreateSharedCircle.mock.calls[0] as [Record<string, unknown>];
    expect(circleRow.myRole).toBe('owner');
    expect(circleRow.createdBy).toBe('me-pid');
    expect(circleRow.name).toBe('Book club');
    // The LOCAL row keeps the numeric epoch...
    expect(circleRow.createdAt).toBe(1000);
    const [member] = mockUpsertMember.mock.calls[0] as [Record<string, unknown>];
    expect(member.role).toBe('owner');
    expect(member.displayName).toBe('Ryan');
    // ...but the RELAY create is sent an ISO-8601 STRING (BACKEND.md contract);
    // sending a number was the bug that made the worker 400 and persist nothing.
    expect(mockCreateCircle).toHaveBeenCalledTimes(1);
    const [relayParams] = mockCreateCircle.mock.calls[0] as [Record<string, unknown>];
    expect(relayParams.createdAt).toBe(new Date(1000).toISOString());
    expect(typeof relayParams.createdAt).toBe('string');
  });

  it('should report relayPersisted=false when the relay create fails', async () => {
    mockCreateCircle.mockResolvedValue(false);

    const created = await createOwnedSharedCircle('Book club', 'Ryan', 1000);

    expect(created).not.toBeNull();
    expect(created?.relayPersisted).toBe(false);
    // The local circle is still persisted so a later retry can re-register it.
    expect(mockCreateSharedCircle).toHaveBeenCalledTimes(1);
  });

  it('should return null when there is no device identity', async () => {
    mockGetIdentity.mockResolvedValue(null);

    const created = await createOwnedSharedCircle('Book club', 'Ryan');

    expect(created).toBeNull();
    expect(mockCreateSharedCircle).not.toHaveBeenCalled();
  });
});

describe('ensureOwnedCircleRegistered', () => {
  const OWNER_CIRCLE = { id: 'c1', name: 'VCs', myRole: 'owner', createdAt: 1000, circleKey: 'ck' };

  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue(OWNER_CIRCLE);
    mockUpsertMember.mockReset().mockResolvedValue(undefined);
    mockCreateCircle.mockReset().mockResolvedValue(true);
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
  });

  it('should fast-path (no relay create) when already marked registered', async () => {
    mockGetSetting.mockResolvedValue('1000');

    const ok = await ensureOwnedCircleRegistered('c1', 'Ryan', 2000);

    expect(ok).toBe(true);
    expect(mockCreateCircle).not.toHaveBeenCalled();
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should (re)register on the relay and mark it when not yet registered', async () => {
    const ok = await ensureOwnedCircleRegistered('c1', 'Ryan', 2000);

    expect(ok).toBe(true);
    // The relay create is (re)run with the circle's stored name + ISO createdAt.
    expect(mockCreateCircle).toHaveBeenCalledTimes(1);
    const [relayParams] = mockCreateCircle.mock.calls[0] as [Record<string, unknown>];
    expect(relayParams.circleId).toBe('c1');
    expect(relayParams.name).toBe('VCs');
    expect(relayParams.createdAt).toBe(new Date(1000).toISOString());
    // The marker is recorded so later shares fast-path.
    const [key, value] = mockSetSetting.mock.calls[0] as [string, string];
    expect(key).toBe(sharedCircleRelayRegisteredKey('c1'));
    expect(value).toBe('2000');
  });

  it('should NOT mark registered when the relay create fails', async () => {
    mockCreateCircle.mockResolvedValue(false);

    const ok = await ensureOwnedCircleRegistered('c1', 'Ryan', 2000);

    expect(ok).toBe(false);
    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should refuse to register a circle this device does not own', async () => {
    mockGetSharedCircle.mockResolvedValue({ ...OWNER_CIRCLE, myRole: 'member' });

    const ok = await ensureOwnedCircleRegistered('c1', 'Ryan', 2000);

    expect(ok).toBe(false);
    expect(mockCreateCircle).not.toHaveBeenCalled();
  });

  it('should return false when the local circle is unknown', async () => {
    mockGetSharedCircle.mockResolvedValue(null);

    const ok = await ensureOwnedCircleRegistered('missing', 'Ryan', 2000);

    expect(ok).toBe(false);
    expect(mockCreateCircle).not.toHaveBeenCalled();
  });
});

describe('mintCircleInvite', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue({ id: 'c1', circleKey: 'ck', name: 'Book club' });
    mockInvite.mockReset().mockResolvedValue(true);
    tokenSeq = 0;
  });

  it('should wrap the key to a fresh token and return a shareable url', async () => {
    const minted = await mintCircleInvite('c1', { now: 1000 });

    expect(minted).not.toBeNull();
    expect(minted?.url).toBe(`https://thedunbar.app/circle-invite/${minted?.token}`);
    expect(minted?.relayPersisted).toBe(true);
    const [circleId, payload] = mockInvite.mock.calls[0] as [string, Record<string, unknown>];
    expect(circleId).toBe('c1');
    expect(payload.wrappedKey).toBe('wrapped-key');
    expect(payload.role).toBe('member');
  });

  it('should pass an optional invitee label through to the relay invite', async () => {
    await mintCircleInvite('c1', { label: '  Alex Rivera  ', now: 1000 });

    const [, payload] = mockInvite.mock.calls[0] as [string, Record<string, unknown>];

    expect(payload.label).toBe('Alex Rivera');
  });

  it('should send a null label for an anonymous (unnamed) invite', async () => {
    await mintCircleInvite('c1', { now: 1000 });

    const [, payload] = mockInvite.mock.calls[0] as [string, Record<string, unknown>];

    expect(payload.label).toBeNull();
  });

  it('should report relayPersisted=false when the relay invite fails', async () => {
    mockInvite.mockResolvedValue(false);

    const minted = await mintCircleInvite('c1', { now: 1000 });

    expect(minted).not.toBeNull();
    expect(minted?.relayPersisted).toBe(false);
    // A token/url is still returned, but the caller must not present it as live.
    expect(minted?.token).toBeTruthy();
  });

  it('should return null when the circle is unknown', async () => {
    mockGetSharedCircle.mockResolvedValue(null);

    const minted = await mintCircleInvite('missing');

    expect(minted).toBeNull();
    expect(mockInvite).not.toHaveBeenCalled();
  });
});

describe('listPendingInvites', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue({ id: 'c1', myRole: 'owner', circleKey: 'ck' });
    mockListInvites.mockReset();
  });

  it('should map relay invites into pending invites with a shareable url', async () => {
    mockListInvites.mockResolvedValue([
      { token: 'tokAAAAAAAAAAAAAAAAA', label: 'Alex', createdAt: 'c', expiresAt: 'e', status: 'pending' },
      { token: 'tokBBBBBBBBBBBBBBBBB', label: null, createdAt: 'c2', expiresAt: 'e2', status: 'pending' },
    ]);

    const invites = await listPendingInvites('c1');

    expect(invites).toHaveLength(2);
    const [first, second] = invites;
    expect(first.label).toBe('Alex');
    expect(first.url).toBe('https://thedunbar.app/circle-invite/tokAAAAAAAAAAAAAAAAA');
    expect(second.label).toBeNull();
  });

  it('should return an empty list for a non-owner (never calls the relay)', async () => {
    mockGetSharedCircle.mockResolvedValue({ id: 'c1', myRole: 'member', circleKey: 'ck' });

    const invites = await listPendingInvites('c1');

    expect(invites).toEqual([]);
    expect(mockListInvites).not.toHaveBeenCalled();
  });

  it('should return an empty list when the relay is unreachable (null)', async () => {
    mockListInvites.mockResolvedValue(null);

    const invites = await listPendingInvites('c1');

    expect(invites).toEqual([]);
  });
});

describe('revokeCircleInvite', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue({ id: 'c1', myRole: 'owner', circleKey: 'ck' });
    mockRevokeInvite.mockReset().mockResolvedValue(true);
  });

  it('should ask the relay to revoke and return its result', async () => {
    const ok = await revokeCircleInvite('c1', 'tokAAAAAAAAAAAAAAAAA');

    expect(ok).toBe(true);
    const [circleId, token] = mockRevokeInvite.mock.calls[0] as [string, string];
    expect(circleId).toBe('c1');
    expect(token).toBe('tokAAAAAAAAAAAAAAAAA');
  });

  it('should refuse (and not call the relay) for a non-owner', async () => {
    mockGetSharedCircle.mockResolvedValue({ id: 'c1', myRole: 'member', circleKey: 'ck' });

    const ok = await revokeCircleInvite('c1', 'tokAAAAAAAAAAAAAAAAA');

    expect(ok).toBe(false);
    expect(mockRevokeInvite).not.toHaveBeenCalled();
  });
});

describe('revokeCircleMember', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue({ id: 'c1', myRole: 'owner', circleKey: 'ck' });
    mockRevokeMember.mockReset().mockResolvedValue(true);
    mockDeleteContributionsByContributor.mockReset().mockResolvedValue(undefined);
    mockDeleteMember.mockReset().mockResolvedValue(undefined);
    mockBumpVersion.mockReset();
  });

  it('should revoke on the relay then delete the member local rows + bump version', async () => {
    const ok = await revokeCircleMember('c1', 'them-pid');

    expect(ok).toBe(true);
    const [, contributorId] = mockDeleteContributionsByContributor.mock.calls[0] as [string, string];
    expect(contributorId).toBe('them-pid');
    expect(mockDeleteMember).toHaveBeenCalledWith('c1', 'them-pid');
    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should refuse to revoke yourself (the owner) and not touch local state', async () => {
    const ok = await revokeCircleMember('c1', IDENTITY.participantId);

    expect(ok).toBe(false);
    expect(mockRevokeMember).not.toHaveBeenCalled();
    expect(mockDeleteMember).not.toHaveBeenCalled();
  });

  it('should NOT reconcile local state when the relay revoke fails', async () => {
    mockRevokeMember.mockResolvedValue(false);

    const ok = await revokeCircleMember('c1', 'them-pid');

    expect(ok).toBe(false);
    expect(mockDeleteContributionsByContributor).not.toHaveBeenCalled();
    expect(mockDeleteMember).not.toHaveBeenCalled();
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });
});

describe('joinSharedCircle', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockCreateSharedCircle.mockReset().mockResolvedValue(undefined);
    mockUpsertMember.mockReset().mockResolvedValue(undefined);
    mockClearSharedCircleDeletedTomb.mockReset().mockResolvedValue(undefined);
    mockGetInvite.mockReset();
    mockJoinInvite.mockReset();
  });

  it('should clear a prior delete tombstone so a deliberate re-join revives the circle', async () => {
    mockGetInvite.mockResolvedValue({
      circleId: 'c1',
      name: 'Book club',
      wrappedKey: 'good',
      members: [{ participantId: 'owner-pid', publicKey: 'opk', role: 'owner', displayName: 'Ada' }],
    });
    mockJoinInvite.mockResolvedValue(null);

    await joinSharedCircle('AbC123def456GHI789jk', 'Ryan', 2000);

    expect(mockClearSharedCircleDeletedTomb).toHaveBeenCalledWith('c1');
  });

  it('should unwrap the key, register on the relay, and persist the circle + members locally', async () => {
    mockGetInvite.mockResolvedValue({
      circleId: 'c1',
      name: 'Book club',
      wrappedKey: 'good',
      members: [{ participantId: 'owner-pid', publicKey: 'opk', role: 'owner', displayName: 'Ada' }],
    });
    mockJoinInvite.mockResolvedValue({
      circleId: 'c1',
      name: 'Book club',
      wrappedKey: 'good',
      members: [
        { participantId: 'owner-pid', publicKey: 'opk', role: 'owner', displayName: 'Ada' },
        { participantId: 'me-pid', publicKey: 'mpk', role: 'member', displayName: 'Ryan' },
      ],
    });

    const joined = await joinSharedCircle('AbC123def456GHI789jk', 'Ryan', 2000);

    expect(joined).toEqual({ circleId: 'c1' });
    const [circleRow] = mockCreateSharedCircle.mock.calls[0] as [Record<string, unknown>];
    expect(circleRow.myRole).toBe('member');
    expect(circleRow.createdBy).toBe('owner-pid');
    // owner + me from the join echo, plus the defensive self-upsert
    expect(mockUpsertMember.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('should return null when the token cannot unwrap the circle key', async () => {
    mockGetInvite.mockResolvedValue({ circleId: 'c1', name: 'x', wrappedKey: 'bad', members: [] });

    const joined = await joinSharedCircle('AbC123def456GHI789jk', 'Ryan');

    expect(joined).toBeNull();
    expect(mockCreateSharedCircle).not.toHaveBeenCalled();
  });

  it('should return null when the invite does not resolve (dormant relay)', async () => {
    mockGetInvite.mockResolvedValue(null);

    const joined = await joinSharedCircle('AbC123def456GHI789jk', 'Ryan');

    expect(joined).toBeNull();
  });
});

describe('stopSharingCircle', () => {
  const NOW = 1_785_600_000_000;

  beforeEach(() => {
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockDeleteSetting.mockReset().mockResolvedValue(undefined);
    mockDeleteSharedCircleLocal.mockReset().mockResolvedValue(undefined);
    mockMarkSharedCircleDeleted.mockReset().mockResolvedValue(undefined);
    mockBumpVersion.mockReset();
  });

  it('should stamp the id-keyed delete tombstone so the un-share survives sync + relay', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );

    await stopSharingCircle('inner', NOW);

    expect(mockMarkSharedCircleDeleted).toHaveBeenCalledWith('sc1', NOW);
  });

  it('should stamp the un-share tombstone and drop the mapping + share-at', async () => {
    // A live share: `shared_circle_for:inner` → sc1, no prior tombstone.
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );

    const result = await stopSharingCircle('inner', NOW);

    const tombWrite = mockSetSetting.mock.calls.find(([k]) => k === 'shared_circle_for_tomb:inner');
    const deletedKeys = mockDeleteSetting.mock.calls.map(([k]) => k);

    expect(result).toEqual({ unshared: true, sharedCircleId: 'sc1' });
    expect(tombWrite).toEqual(['shared_circle_for_tomb:inner', String(NOW)]);
    expect(deletedKeys).toEqual(
      expect.arrayContaining(['shared_circle_for:inner', 'shared_circle_for_at:inner']),
    );
  });

  it('should tear down the local relay/registry rows for the un-shared circle', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );

    await stopSharingCircle('inner', NOW);

    const [torndownId] = mockDeleteSharedCircleLocal.mock.calls[0] as [string];

    expect(mockDeleteSharedCircleLocal).toHaveBeenCalledTimes(1);
    expect(torndownId).toBe('sc1');
  });

  it('should keep the tombstone grow-only (max of the existing tomb and now)', async () => {
    // An existing tombstone is NEWER than `now` — it must not be regressed.
    const laterTomb = NOW + 5_000;
    mockGetSetting.mockImplementation(async (key: string) => {
      if (key === 'shared_circle_for:inner') return 'sc1';
      if (key === 'shared_circle_for_tomb:inner') return String(laterTomb);
      return undefined;
    });

    await stopSharingCircle('inner', NOW);

    const tombWrite = mockSetSetting.mock.calls.find(([k]) => k === 'shared_circle_for_tomb:inner');

    expect(tombWrite).toEqual(['shared_circle_for_tomb:inner', String(laterTomb)]);
  });

  it('should be a no-op on an already-personal circle (no mapping)', async () => {
    mockGetSetting.mockResolvedValue(undefined);

    const result = await stopSharingCircle('inner', NOW);

    expect(result).toEqual({ unshared: false, sharedCircleId: null });
    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(mockDeleteSetting).not.toHaveBeenCalled();
    expect(mockDeleteSharedCircleLocal).not.toHaveBeenCalled();
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });

  it('should bump the store version so the shared badge clears immediately', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );

    await stopSharingCircle('inner', NOW);

    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should never throw into the UI, even when a write fails', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );
    mockDeleteSetting.mockRejectedValue(new Error('db gone'));

    const result = await stopSharingCircle('inner', NOW);

    expect(result).toEqual({ unshared: false, sharedCircleId: null });
  });
});
