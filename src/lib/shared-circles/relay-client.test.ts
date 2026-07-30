/// <reference types="jest" />

// The relay path is gated by `isSharedCircleRelayConfigured()` and points at
// `SHARED_CIRCLE_RELAY_BASE_URL`. Mock the config so we control the gate + host
// without depending on expo-constants. `fetch` is mocked globally (the real
// `fetchWithTimeout` wrapper runs on top of it) so we assert the exact URL,
// method, headers, and body sent to the relay — never hitting a live server.
const mockIsConfigured = jest.fn(() => true);
jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://relay.test',
  isSharedCircleRelayConfigured: () => mockIsConfigured(),
}));

/* eslint-disable import/first */
import {
  canonicalCreateCircle,
  canonicalGetOps,
  canonicalInvite,
  canonicalJoin,
  canonicalMessage,
  canonicalOp,
  createCircle,
  getInvite,
  getMembers,
  getOps,
  invite,
  joinInvite,
  postOps,
  SIGNING_VERSION,
  stableStringify,
} from './relay-client';

const mockFetch = jest.fn();

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  mockIsConfigured.mockReturnValue(true);
  mockFetch.mockReset();
  (globalThis as { fetch: unknown }).fetch = mockFetch;
});

describe('signing canonicalization', () => {
  it('should sort object keys so field order does not change the message', () => {
    const a = stableStringify({ b: 1, a: 2, c: { y: 1, x: 2 } });
    const b = stableStringify({ c: { x: 2, y: 1 }, a: 2, b: 1 });

    expect(a).toBe(b);
    expect(a).toBe('{"a":2,"b":1,"c":{"x":2,"y":1}}');
  });

  it('should namespace messages by domain, version, and type', () => {
    const msg = canonicalMessage('create', { z: 1 });

    expect(msg).toBe(`dunbar.shared-circle:${SIGNING_VERSION}:create:{"z":1}`);
  });

  it('should build distinct, stable messages per request type', () => {
    const create = canonicalCreateCircle({ circleId: 'c1', name: 'X', createdBy: 'p', createdAt: 1 });
    const inviteMsg = canonicalInvite({ circleId: 'c1', token: 't', role: 'member', wrappedKey: 'w', expiresAt: 9 });
    const join = canonicalJoin({ token: 't', participantId: 'p', publicKey: 'k', displayName: 'Al' });
    const getOpsMsg = canonicalGetOps({ circleId: 'c1', sinceSeq: 5 });

    expect(create).toContain(':create:');
    expect(inviteMsg).toContain(':invite:');
    expect(join).toContain(':join:');
    expect(getOpsMsg).toContain(':get-ops:');
    expect(create).not.toBe(inviteMsg);
  });

  it('should sign an op over the raw ciphertext', () => {
    expect(canonicalOp('BASE64CIPHERTEXT==')).toBe('BASE64CIPHERTEXT==');
  });
});

describe('createCircle', () => {
  const params = {
    circleId: 'c1',
    name: 'Book Club',
    owner: { participantId: 'p-owner', publicKey: 'ownerpub' },
    createdAt: 1_000,
    sig: 'owner-sig',
  };

  it('should POST to /api/circle/create and return true on ok', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));

    const ok = await createCircle(params);

    expect(ok).toBe(true);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/create');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual(params);
  });

  it('should return false and NOT call fetch when the relay is dormant', async () => {
    mockIsConfigured.mockReturnValue(false);

    const ok = await createCircle(params);

    expect(ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should return false on a non-ok response', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, false));

    const ok = await createCircle(params);

    expect(ok).toBe(false);
  });

  it('should return false (not throw) on a transport failure', async () => {
    mockFetch.mockRejectedValue(new Error('offline'));

    const ok = await createCircle(params);

    expect(ok).toBe(false);
  });
});

describe('invite', () => {
  it('should POST with owner signed headers', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));

    const ok = await invite(
      'c1',
      { token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5 },
      { participantId: 'p-owner', sig: 'owner-sig' },
    );

    expect(ok).toBe(true);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/invite');
    expect(init.headers['X-Circle-Participant']).toBe('p-owner');
    expect(init.headers['X-Circle-Signature']).toBe('owner-sig');
    expect(JSON.parse(init.body)).toEqual({ token: 't1', role: 'member', wrappedKey: 'wk', expiresAt: 5 });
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
  it('should POST the member payload and return the join result', async () => {
    const result = { circleId: 'c1', name: 'Book Club', wrappedKey: 'wk', members: [] };
    mockFetch.mockResolvedValue(jsonResponse(result, true));

    const member = { participantId: 'p-b', publicKey: 'bpub', displayName: 'Bob', sig: 'bob-sig' };
    const got = await joinInvite('t1', member);

    expect(got).toEqual(result);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle-invite/t1');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual(member);
  });
});

describe('postOps', () => {
  it('should return the assigned seq', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ seq: 7 }, true));

    const res = await postOps('c1', { contributorId: 'p-a', ciphertext: 'ct', sig: 'op-sig' });

    expect(res).toEqual({ seq: 7 });
    expect(mockFetch.mock.calls[0][0]).toBe('https://relay.test/api/circle/c1/ops');
  });

  it('should return null when the response omits seq', async () => {
    mockFetch.mockResolvedValue(jsonResponse({}, true));

    const res = await postOps('c1', { contributorId: 'p-a', ciphertext: 'ct', sig: 'op-sig' });

    expect(res).toBeNull();
  });
});

describe('getOps', () => {
  it('should send the since query + member signed headers and return ops', async () => {
    const body = { ops: [{ seq: 1, contributorId: 'p-a', ciphertext: 'ct', sig: 's' }], latest: 1 };
    mockFetch.mockResolvedValue(jsonResponse(body, true));

    const res = await getOps('c1', 0, { participantId: 'p-a', sig: 'pull-sig' });

    expect(res).toEqual(body);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://relay.test/api/circle/c1/ops?since=0');
    expect(init.headers['X-Circle-Participant']).toBe('p-a');
    expect(init.headers['X-Circle-Signature']).toBe('pull-sig');
  });

  it('should default latest to sinceSeq when the relay omits it', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ops: [] }, true));

    const res = await getOps('c1', 12, { participantId: 'p-a', sig: 's' });

    expect(res).toEqual({ ops: [], latest: 12 });
  });
});

describe('getMembers', () => {
  it('should return the members array', async () => {
    const members = [{ participantId: 'p-a', publicKey: 'k' }];
    mockFetch.mockResolvedValue(jsonResponse({ members }, true));

    const got = await getMembers('c1');

    expect(got).toEqual(members);
    expect(mockFetch.mock.calls[0][0]).toBe('https://relay.test/api/circle/c1/members');
  });

  it('should return null when dormant', async () => {
    mockIsConfigured.mockReturnValue(false);

    const got = await getMembers('c1');

    expect(got).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
