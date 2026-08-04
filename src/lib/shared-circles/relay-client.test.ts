/// <reference types="jest" />

// The relay path is gated by `isSharedCircleRelayConfigured()` and points at
// `SHARED_CIRCLE_RELAY_BASE_URL`. Mock the config so we control the gate + host
// without depending on expo-constants. `fetch` is mocked globally (the real
// `fetchWithTimeout` wrapper runs on top of it) so we assert the exact URL,
// method, headers, and body sent to the relay — never hitting a live server. A
// deterministic signer lets us assert the EXACT canonical message signed.
const mockIsConfigured = jest.fn(() => true);
jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://relay.test',
  isSharedCircleRelayConfigured: () => mockIsConfigured(),
}));

/* eslint-disable import/first */
import {
  CIRCLE_ACTION,
  canonicalCreateCircle,
  canonicalInvite,
  canonicalJoin,
  canonicalListInvites,
  canonicalOp,
  canonicalReadMembers,
  canonicalReadOps,
  canonicalRevokeInvite,
  canonicalRevokeMember,
  createCircle,
  getInvite,
  getMembers,
  getOps,
  invite,
  joinInvite,
  listInvites,
  postOps,
  type RequestSigner,
  revokeInvite,
  revokeMember,
} from './relay-client';

const mockFetch = jest.fn();

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

// A signer that records every message it signs and returns a deterministic sig,
// so tests can assert both the exact canonical bytes and where the sig lands.
function recordingSigner(participantId = 'p-owner'): RequestSigner & { signed: string[] } {
  const signed: string[] = [];
  return {
    participantId,
    signed,
    sign: (message: string) => {
      signed.push(message);
      return `sig(${message})`;
    },
  };
}

beforeEach(() => {
  mockIsConfigured.mockReturnValue(true);
  mockFetch.mockReset();
  (globalThis as { fetch: unknown }).fetch = mockFetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('canonicalization — array-parts (matches dunbar-website/BACKEND.md)', () => {
  it('should emit the EXACT create parts bytes (createdAt is an ISO STRING, not a number)', () => {
    const msg = canonicalCreateCircle({
      circleId: 'c1',
      name: 'Book Club',
      participantId: 'p-owner',
      publicKey: 'OWNERPUB',
      createdAt: '2021-01-01T00:00:00.000Z',
    });

    expect(msg).toBe(
      '["dunbar.circle.create.v1","c1","Book Club","p-owner","OWNERPUB","2021-01-01T00:00:00.000Z"]',
    );
  });

  it('should emit the EXACT op parts bytes (binds circleId + contributorId + ciphertext)', () => {
    const msg = canonicalOp({ circleId: 'c1', contributorId: 'p-a', ciphertext: 'CIPHER' });

    expect(msg).toBe('["dunbar.circle.op.v1","c1","p-a","CIPHER"]');
  });

  it('should emit the EXACT read-ops parts bytes with numeric since + timestamp', () => {
    const msg = canonicalReadOps({ circleId: 'c1', participantId: 'p-a', since: 5, timestamp: 1700000000000 });

    expect(msg).toBe('["dunbar.circle.read-ops.v1","c1","p-a",5,1700000000000]');
  });

  it('should coerce number fields so string inputs still serialize as JSON numbers', () => {
    const invited = canonicalInvite({
      circleId: 'c1',
      participantId: 'p-owner',
      token: 't',
      role: 'member',
      wrappedKey: 'wk',
      // simulate a stringy value slipping in — must serialize as a number
      expiresAt: '9' as unknown as number,
    });

    expect(invited).toBe('["dunbar.circle.invite.v1","c1","p-owner","t","member","wk",9]');
  });

  it('should default displayName to "" in join parts and bind circleId', () => {
    const joined = canonicalJoin({ circleId: 'c1', participantId: 'p-b', publicKey: 'BPUB' });

    expect(joined).toBe('["dunbar.circle.join.v1","c1","p-b","BPUB",""]');
  });

  it('should emit read-members parts with a numeric timestamp', () => {
    const msg = canonicalReadMembers({ circleId: 'c1', participantId: 'p-a', timestamp: 42 });

    expect(msg).toBe('["dunbar.circle.read-members.v1","c1","p-a",42]');
  });

  it('should emit list-invites parts with a numeric timestamp', () => {
    const msg = canonicalListInvites({ circleId: 'c1', participantId: 'p-owner', timestamp: 42 });

    expect(msg).toBe('["dunbar.circle.list-invites.v1","c1","p-owner",42]');
  });

  it('should emit revoke-invite parts binding the token', () => {
    const msg = canonicalRevokeInvite({
      circleId: 'c1',
      participantId: 'p-owner',
      token: 't1',
      timestamp: 42,
    });

    expect(msg).toBe('["dunbar.circle.revoke-invite.v1","c1","p-owner","t1",42]');
  });

  it('should emit revoke-member parts binding the target participant', () => {
    const msg = canonicalRevokeMember({
      circleId: 'c1',
      participantId: 'p-owner',
      targetId: 'p-b',
      timestamp: 42,
    });

    expect(msg).toBe('["dunbar.circle.revoke-member.v1","c1","p-owner","p-b",42]');
  });

  it('should expose stable versioned action tags', () => {
    expect(CIRCLE_ACTION.create).toBe('dunbar.circle.create.v1');
    expect(CIRCLE_ACTION.op).toBe('dunbar.circle.op.v1');
    expect(CIRCLE_ACTION.readOps).toBe('dunbar.circle.read-ops.v1');
  });
});

describe('createCircle', () => {
  it('should sign the create parts and send the sig in the BODY', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));
    const signer = recordingSigner('p-owner');

    const ok = await createCircle(
      { circleId: 'c1', name: 'Book Club', publicKey: 'OWNERPUB', createdAt: '2021-01-01T00:00:00.000Z' },
      signer,
    );

    expect(ok).toBe(true);
    expect(signer.signed[0]).toBe(
      '["dunbar.circle.create.v1","c1","Book Club","p-owner","OWNERPUB","2021-01-01T00:00:00.000Z"]',
    );
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/create');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      circleId: 'c1',
      name: 'Book Club',
      owner: { participantId: 'p-owner', publicKey: 'OWNERPUB' },
      createdAt: '2021-01-01T00:00:00.000Z',
      sig: 'sig(["dunbar.circle.create.v1","c1","Book Club","p-owner","OWNERPUB","2021-01-01T00:00:00.000Z"])',
    });
    // sig must NOT be in headers for create
    expect(init.headers['X-Circle-Signature']).toBeUndefined();
  });

  it('should treat a 409 circle_exists as registered (idempotent re-create)', async () => {
    // The relay already has this circle (a prior registration, possibly from
    // another device). For "is it registered?" that is a YES, so re-running
    // create is idempotent and self-healing rather than a failure.
    mockFetch.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'circle_exists' }),
    } as unknown as Response);

    const ok = await createCircle(
      { circleId: 'c1', name: 'Book Club', publicKey: 'OWNERPUB', createdAt: '2021-01-01T00:00:00.000Z' },
      recordingSigner('p-owner'),
    );

    expect(ok).toBe(true);
  });

  it('should return false on a genuine rejection (e.g. 401 bad signature)', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'bad_signature' }),
    } as unknown as Response);

    const ok = await createCircle(
      { circleId: 'c1', name: 'Book Club', publicKey: 'OWNERPUB', createdAt: '2021-01-01T00:00:00.000Z' },
      recordingSigner('p-owner'),
    );

    expect(ok).toBe(false);
  });

  it('should return false and NOT call fetch when dormant', async () => {
    mockIsConfigured.mockReturnValue(false);

    const ok = await createCircle(
      { circleId: 'c1', name: 'X', publicKey: 'K', createdAt: '2021-01-01T00:00:00.000Z' },
      recordingSigner(),
    );

    expect(ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('invite', () => {
  it('should sign invite parts and send the sig in HEADERS', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));
    const signer = recordingSigner('p-owner');

    const ok = await invite(
      'c1',
      { token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5 },
      signer,
    );

    expect(ok).toBe(true);
    expect(signer.signed[0]).toBe('["dunbar.circle.invite.v1","c1","p-owner","t1","member","wk",5]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/invite');
    expect(init.headers['X-Circle-Participant']).toBe('p-owner');
    expect(init.headers['X-Circle-Signature']).toBe(
      'sig(["dunbar.circle.invite.v1","c1","p-owner","t1","member","wk",5])',
    );
    // body carries only the invite payload (no sig)
    expect(JSON.parse(init.body)).toEqual({ token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5 });
  });

  it('should send an optional label in the body but NOT in the signed parts', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));
    const signer = recordingSigner('p-owner');

    await invite(
      'c1',
      { token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5, label: 'Alex' },
      signer,
    );

    // The signature is over the SAME parts as an unlabelled invite (label excluded).
    expect(signer.signed[0]).toBe('["dunbar.circle.invite.v1","c1","p-owner","t1","member","wk",5]');
    const [, init] = mockFetch.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      token: 't1',
      role: 'member',
      wrappedKey: 'wk',
      expiresAt: 5,
      label: 'Alex',
    });
  });

  it('should omit a blank/nullish label from the body', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));

    await invite('c1', { token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5, label: '' }, recordingSigner());

    const [, init] = mockFetch.mock.calls[0];
    expect(JSON.parse(init.body).label).toBeUndefined();
  });
});

describe('getInvite', () => {
  it('should return the parsed invite on ok', async () => {
    const result = { circleId: 'c1', name: 'Book Club', wrappedKey: 'wk', members: [] };
    mockFetch.mockResolvedValue(jsonResponse(result, true));

    const got = await getInvite('t1');

    expect(got).toEqual(result);
    expect(mockFetch.mock.calls[0][0]).toBe('https://relay.test/api/circle-invite/t1');
  });

  it('should return null on a non-ok response', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, false));

    const got = await getInvite('t1');

    expect(got).toBeNull();
  });
});

describe('joinInvite', () => {
  it('should sign join parts (binding circleId) and send the sig in the BODY', async () => {
    const result = { circleId: 'c1', name: 'Book Club', wrappedKey: 'wk', members: [] };
    mockFetch.mockResolvedValue(jsonResponse(result, true));
    const signer = recordingSigner('p-b');

    const got = await joinInvite('t1', { circleId: 'c1', publicKey: 'BPUB', displayName: 'Bob' }, signer);

    expect(got).toEqual(result);
    expect(signer.signed[0]).toBe('["dunbar.circle.join.v1","c1","p-b","BPUB","Bob"]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle-invite/t1');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      participantId: 'p-b',
      publicKey: 'BPUB',
      displayName: 'Bob',
      sig: 'sig(["dunbar.circle.join.v1","c1","p-b","BPUB","Bob"])',
    });
  });
});

describe('postOps', () => {
  it('should send the pre-signed op in the body and return the assigned seq', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ seq: 7 }, true));

    const res = await postOps('c1', { contributorId: 'p-a', ciphertext: 'ct', sig: 'op-sig' });

    expect(res).toEqual({ seq: 7 });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/ops');
    expect(JSON.parse(init.body)).toEqual({ contributorId: 'p-a', ciphertext: 'ct', sig: 'op-sig' });
  });

  it('should return null when the response omits seq', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));

    const res = await postOps('c1', { contributorId: 'p-a', ciphertext: 'ct', sig: 'op-sig' });

    expect(res).toBeNull();
  });
});

describe('getOps', () => {
  it('should sign read-ops with a fresh timestamp and send it + since in HEADERS/query', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const body = { ops: [{ seq: 1, contributorId: 'p-a', ciphertext: 'ct', sig: 's' }], latest: 1 };
    mockFetch.mockResolvedValue(jsonResponse(body, true));
    const signer = recordingSigner('p-a');

    const res = await getOps('c1', 0, signer);

    expect(res).toEqual(body);
    expect(signer.signed[0]).toBe('["dunbar.circle.read-ops.v1","c1","p-a",0,1700000000000]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/ops?since=0');
    expect(init.headers['X-Circle-Participant']).toBe('p-a');
    expect(init.headers['X-Circle-Signature']).toBe(
      'sig(["dunbar.circle.read-ops.v1","c1","p-a",0,1700000000000])',
    );
    expect(init.headers['X-Circle-Timestamp']).toBe('1700000000000');
  });

  it('should default latest to sinceSeq when the relay omits it', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1);
    mockFetch.mockResolvedValue(jsonResponse({ ops: [] }, true));

    const res = await getOps('c1', 12, recordingSigner('p-a'));

    expect(res).toEqual({ ops: [], latest: 12 });
  });
});

describe('getMembers', () => {
  it('should sign read-members with a fresh timestamp sent in HEADERS', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(42);
    const members = [{ participantId: 'p-a', publicKey: 'k' }];
    mockFetch.mockResolvedValue(jsonResponse({ members }, true));
    const signer = recordingSigner('p-a');

    const got = await getMembers('c1', signer);

    expect(got).toEqual(members);
    expect(signer.signed[0]).toBe('["dunbar.circle.read-members.v1","c1","p-a",42]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/members');
    expect(init.headers['X-Circle-Participant']).toBe('p-a');
    expect(init.headers['X-Circle-Timestamp']).toBe('42');
  });

  it('should return null when dormant', async () => {
    mockIsConfigured.mockReturnValue(false);

    const got = await getMembers('c1', recordingSigner('p-a'));

    expect(got).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('listInvites', () => {
  it('should sign list-invites with a fresh timestamp in HEADERS and return the invites', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(99);
    const invites = [{ token: 't1', label: 'Alex', createdAt: 'c', expiresAt: 'e', status: 'pending' }];
    mockFetch.mockResolvedValue(jsonResponse({ invites }, true));
    const signer = recordingSigner('p-owner');

    const got = await listInvites('c1', signer);

    expect(got).toEqual(invites);
    expect(signer.signed[0]).toBe('["dunbar.circle.list-invites.v1","c1","p-owner",99]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/invites');
    expect(init.headers['X-Circle-Participant']).toBe('p-owner');
    expect(init.headers['X-Circle-Timestamp']).toBe('99');
  });

  it('should return null on a non-ok response (e.g. 403 non-owner)', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, false));

    const got = await listInvites('c1', recordingSigner('p-owner'));

    expect(got).toBeNull();
  });
});

describe('revokeInvite', () => {
  it('should DELETE the token with a signed timestamp in HEADERS', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(99);
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }, true));
    const signer = recordingSigner('p-owner');

    const ok = await revokeInvite('c1', 't1', signer);

    expect(ok).toBe(true);
    expect(signer.signed[0]).toBe('["dunbar.circle.revoke-invite.v1","c1","p-owner","t1",99]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/invite/t1');
    expect(init.method).toBe('DELETE');
    expect(init.headers['X-Circle-Timestamp']).toBe('99');
  });

  it('should return false on a non-ok response', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, false));

    const ok = await revokeInvite('c1', 't1', recordingSigner('p-owner'));

    expect(ok).toBe(false);
  });
});

describe('revokeMember', () => {
  it('should POST the member revoke with a signed timestamp in HEADERS', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(99);
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }, true));
    const signer = recordingSigner('p-owner');

    const ok = await revokeMember('c1', 'p-b', signer);

    expect(ok).toBe(true);
    expect(signer.signed[0]).toBe('["dunbar.circle.revoke-member.v1","c1","p-owner","p-b",99]');
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/members/p-b/revoke');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Circle-Participant']).toBe('p-owner');
  });

  it('should return false and NOT call fetch when dormant', async () => {
    mockIsConfigured.mockReturnValue(false);

    const ok = await revokeMember('c1', 'p-b', recordingSigner('p-owner'));

    expect(ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
