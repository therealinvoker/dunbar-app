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
jest.mock('@/lib/shared-circles/relay-client', () => ({
  createCircle: (...args: unknown[]) => mockCreateCircle(...args),
  invite: (...args: unknown[]) => mockInvite(...args),
  getInvite: (...args: unknown[]) => mockGetInvite(...args),
  joinInvite: (...args: unknown[]) => mockJoinInvite(...args),
}));

const mockCreateSharedCircle = jest.fn();
const mockGetSharedCircle = jest.fn();
const mockUpsertMember = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  createSharedCircle: (...args: unknown[]) => mockCreateSharedCircle(...args),
  getSharedCircle: (...args: unknown[]) => mockGetSharedCircle(...args),
  upsertSharedCircleMember: (...args: unknown[]) => mockUpsertMember(...args),
}));

import {
  buildCircleInviteMessage,
  buildCircleInviteUrl,
  circleInviteSubject,
  createOwnedSharedCircle,
  joinSharedCircle,
  mintCircleInvite,
  parseCircleInviteToken,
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
  it('should name the circle and put the url on its own line', () => {
    const message = buildCircleInviteMessage('Inner', 'https://thedunbar.app/circle-invite/tok');

    expect(message).toBe('Join my "Inner" circle on Dunbar:\nhttps://thedunbar.app/circle-invite/tok');
  });

  it('should fall back to a generic label when none is given', () => {
    const message = buildCircleInviteMessage('   ', 'https://x/y');

    expect(message).toBe('Join my "circle" circle on Dunbar:\nhttps://x/y');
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

describe('createOwnedSharedCircle', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockCreateSharedCircle.mockReset().mockResolvedValue(undefined);
    mockUpsertMember.mockReset().mockResolvedValue(undefined);
    mockCreateCircle.mockReset().mockResolvedValue(true);
    tokenSeq = 0;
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

describe('mintCircleInvite', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockGetSharedCircle.mockReset().mockResolvedValue({ id: 'c1', circleKey: 'ck', name: 'Book club' });
    mockInvite.mockReset().mockResolvedValue(true);
    tokenSeq = 0;
  });

  it('should wrap the key to a fresh token and return a shareable url', async () => {
    const minted = await mintCircleInvite('c1', 1000);

    expect(minted).not.toBeNull();
    expect(minted?.url).toBe(`https://thedunbar.app/circle-invite/${minted?.token}`);
    expect(minted?.relayPersisted).toBe(true);
    const [circleId, payload] = mockInvite.mock.calls[0] as [string, Record<string, unknown>];
    expect(circleId).toBe('c1');
    expect(payload.wrappedKey).toBe('wrapped-key');
    expect(payload.role).toBe('member');
  });

  it('should report relayPersisted=false when the relay invite fails', async () => {
    mockInvite.mockResolvedValue(false);

    const minted = await mintCircleInvite('c1', 1000);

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

describe('joinSharedCircle', () => {
  beforeEach(() => {
    mockGetIdentity.mockReset().mockResolvedValue(IDENTITY);
    mockCreateSharedCircle.mockReset().mockResolvedValue(undefined);
    mockUpsertMember.mockReset().mockResolvedValue(undefined);
    mockGetInvite.mockReset();
    mockJoinInvite.mockReset();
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
