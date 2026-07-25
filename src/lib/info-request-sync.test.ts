/// <reference types="jest" />
const mockFetch = jest.fn();
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetch(...args),
}));
// The sync module pulls in the repository (and thus the SQLite-backed db) at
// load time, which has no native binding under Jest. Stub it like the
// repository tests do; the dormant-backend paths never touch it anyway.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
// Mock config so we can toggle the backend gate per-test: dormant (default)
// exercises the safe no-op path, configured exercises the real POST payload.
let mockBackendConfigured = false;
jest.mock('@/lib/config', () => ({
  FRIEND_UPDATE_BASE_URL: 'https://thedunbar.app',
  MINT_API_SECRET: 'test-secret',
  isFriendUpdateBackendConfigured: () => mockBackendConfigured,
}));
// Repository functions the poll uses. Mocked so we can feed it a preview-minted
// (unsent) pending row and assert the answer round-trip still applies.
const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
const mockListInfoRequests = jest.fn();
const mockApplyInfoRequestAnswer = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  listInfoRequests: (...args: unknown[]) => mockListInfoRequests(...args),
  applyInfoRequestAnswer: (...args: unknown[]) => mockApplyInfoRequestAnswer(...args),
}));

import {
  INFO_REQUESTS_PULL_THROTTLE_MS,
  mintInfoRequest,
  pullInfoRequestAnswers,
  shouldPullInfoRequests,
} from './info-request-sync';

describe('shouldPullInfoRequests', () => {
  const NOW = 1_700_000_000_000;

  it('should allow a pull when there is no prior cursor', () => {
    const due = shouldPullInfoRequests(undefined, NOW);

    expect(due).toBe(true);
  });

  it('should block a pull inside the throttle window', () => {
    const due = shouldPullInfoRequests(NOW - 1000, NOW);

    expect(due).toBe(false);
  });

  it('should allow a pull once the throttle window has elapsed', () => {
    const due = shouldPullInfoRequests(NOW - INFO_REQUESTS_PULL_THROTTLE_MS - 1, NOW);

    expect(due).toBe(true);
  });

  it('should allow a pull when the cursor is not a finite number', () => {
    const due = shouldPullInfoRequests(Number.NaN, NOW);

    expect(due).toBe(true);
  });
});

describe('backend calls while dormant (backend not configured)', () => {
  beforeEach(() => {
    mockBackendConfigured = false;
    mockFetch.mockClear();
  });

  it('should no-op mintInfoRequest without hitting the network', async () => {
    await mintInfoRequest({
      token: 'tok',
      ownerRef: 'anon',
      requesterName: 'Ryan',
      fields: ['birthday'],
      expiresAt: Date.now() + 1000,
    });

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should no-op pullInfoRequestAnswers without hitting the network', async () => {
    await pullInfoRequestAnswers();

    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('mintInfoRequest payload (backend configured)', () => {
  beforeEach(() => {
    mockBackendConfigured = true;
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true });
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should POST the friend known name as knownName alongside the fields', async () => {
    const expiresAt = Date.now() + 1000;

    await mintInfoRequest({
      token: 'tok123456789012345678',
      ownerRef: 'anon',
      requesterName: 'Ryan',
      firstName: 'Sam',
      knownName: 'Sam Rivera',
      fields: ['birthday', 'email'],
      expiresAt,
    });

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;

    expect(url).toBe('https://thedunbar.app/api/friend-update/mint');
    expect(body.knownName).toBe('Sam Rivera');
    expect(body.fields).toEqual(['birthday', 'email']);
  });

  it('should omit knownName from the payload when it was not supplied', async () => {
    await mintInfoRequest({
      token: 'tok123456789012345678',
      ownerRef: 'anon',
      requesterName: 'Ryan',
      fields: ['phone'],
      expiresAt: Date.now() + 1000,
    });

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;

    expect('knownName' in body).toBe(false);
  });

  it('should POST the test flag when a self-test request is minted', async () => {
    await mintInfoRequest({
      token: 'tok123456789012345678',
      ownerRef: 'anon',
      requesterName: 'Ryan',
      fields: ['phone'],
      expiresAt: Date.now() + 1000,
      test: true,
    });

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;

    expect(body.test).toBe(true);
  });

  it('should omit the test flag for an ordinary request', async () => {
    await mintInfoRequest({
      token: 'tok123456789012345678',
      ownerRef: 'anon',
      requesterName: 'Ryan',
      fields: ['phone'],
      expiresAt: Date.now() + 1000,
    });

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;

    expect('test' in body).toBe(false);
  });
});

describe('pullInfoRequestAnswers picks up preview-minted (unsent) requests', () => {
  beforeEach(() => {
    mockBackendConfigured = true;
    mockFetch.mockReset();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockListInfoRequests.mockReset().mockResolvedValue([]);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should apply the answer for a pending request even when it was never sent (sent:false)', async () => {
    // A preview-minted row: link is live + tracked, but the user never tapped
    // Send, so `sent` is false. The poll must still watch it (it selects purely
    // by status:'pending') and flow the friend's answer back.
    mockListInfoRequests.mockResolvedValue([
      {
        id: 'ir1',
        personId: 'p1',
        token: 'tok_preview',
        fields: ['birthday'],
        medium: 'text',
        status: 'pending',
        sent: false,
        sentAt: 1,
        expiresAt: 2,
      },
    ]);
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({
            ok: true,
            json: async () => ({ status: 'received', answers: { birthday: { month: 1, day: 2 } } }),
          })
        : Promise.resolve({ ok: true }),
    );

    await pullInfoRequestAnswers();

    expect(mockListInfoRequests).toHaveBeenCalledWith({ status: 'pending' });
    expect(mockApplyInfoRequestAnswer).toHaveBeenCalledWith('ir1', { birthday: { month: 1, day: 2 } });
  });
});
