/// <reference types="jest" />
const mockFetch = jest.fn();
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetch(...args),
}));
// The networked calls route through `relayFetch`, which reads `Platform.OS` and
// the desktop `window.__dunbarRelayFetch` bridge. Mock react-native's Platform so
// we can flip between the desktop-web (bridge) and native (direct fetch) paths;
// default to native so the existing direct-fetch assertions are unaffected.
jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return (globalThis as { __mockPlatformOS?: string }).__mockPlatformOS ?? 'ios';
    },
  },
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
const mockListInfoRequestsToPoll = jest.fn();
const mockExpireStale = jest.fn();
const mockMarkInfoRequestsChecked = jest.fn();
const mockApplyInfoRequestAnswer = jest.fn();
const mockMarkInfoRequestDead = jest.fn();
const mockMarkInfoRequestExpired = jest.fn();
const mockGetPerson = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  listInfoRequestsToPoll: (...args: unknown[]) => mockListInfoRequestsToPoll(...args),
  expireStalePendingInfoRequests: (...args: unknown[]) => mockExpireStale(...args),
  markInfoRequestsChecked: (...args: unknown[]) => mockMarkInfoRequestsChecked(...args),
  applyInfoRequestAnswer: (...args: unknown[]) => mockApplyInfoRequestAnswer(...args),
  markInfoRequestDead: (...args: unknown[]) => mockMarkInfoRequestDead(...args),
  markInfoRequestExpired: (...args: unknown[]) => mockMarkInfoRequestExpired(...args),
  getPerson: (...args: unknown[]) => mockGetPerson(...args),
}));
// The 404 re-mint repair path resolves the requester identity + friend name.
// Default to a set display name so a re-mint is ATTEMPTED (the backend needs a
// non-empty requester name); individual tests override to exercise the
// unrepairable path.
let mockDisplayName = 'Ryan';
jest.mock('@/hooks/use-user-display-name', () => ({
  getUserDisplayName: () => mockDisplayName,
}));
jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: () => Promise.resolve('anon'),
}));
jest.mock('@/lib/broadcast', () => ({
  firstNameOf: (name: string) => String(name).trim().split(/\s+/)[0] ?? '',
}));
// The App Store review prompt hangs off this path — a friend answered and their contact was updated
// without the user lifting a finger. Mocked so this suite asserts only the WIRING (fired exactly when
// a field actually changed), leaving the cooldown/cap policy to `lib/store-review.test.ts`.
const mockNoteAssistantAnswerApplied = jest.fn();
jest.mock('@/lib/store-review', () => ({
  noteAssistantAnswerApplied: () => mockNoteAssistantAnswerApplied(),
}));

import {
  INFO_REQUESTS_MAX_POLL_PER_CYCLE,
  INFO_REQUESTS_POLL_INTERVAL_MS,
  INFO_REQUESTS_PULL_THROTTLE_MS,
  mintInfoRequest,
  pullInfoRequestAnswers,
  shouldPullInfoRequests,
  startInfoRequestAnswerPolling,
  verifyInfoRequestRegistered,
} from './info-request-sync';

type MutableGlobal = { __mockPlatformOS?: string; __dunbarRelayFetch?: unknown };
function setPlatform(os: string | undefined): void {
  if (os === undefined) delete (globalThis as MutableGlobal).__mockPlatformOS;
  else (globalThis as MutableGlobal).__mockPlatformOS = os;
}
function setRelayBridge(fn: unknown): void {
  if (fn === undefined) delete (globalThis as MutableGlobal).__dunbarRelayFetch;
  else (globalThis as MutableGlobal).__dunbarRelayFetch = fn;
}

afterEach(() => {
  setPlatform(undefined);
  setRelayBridge(undefined);
});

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
    mockListInfoRequestsToPoll.mockReset().mockResolvedValue([]);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should apply the answer for a pending request even when it was never sent (sent:false)', async () => {
    // A preview-minted row: link is live + tracked, but the user never tapped
    // Send, so `sent` is false. The poll must still watch it (it selects purely
    // by status:'pending') and flow the friend's answer back.
    mockListInfoRequestsToPoll.mockResolvedValue([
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

    expect(mockListInfoRequestsToPoll).toHaveBeenCalledWith(
      INFO_REQUESTS_MAX_POLL_PER_CYCLE,
      expect.any(Number),
    );
    expect(mockApplyInfoRequestAnswer).toHaveBeenCalledWith('ir1', { birthday: { month: 1, day: 2 } });
  });
});

describe('pullInfoRequestAnswers fires the review trigger on an auto-applied answer', () => {
  const answeredRow = {
    id: 'ir1',
    personId: 'p1',
    token: 'tok_answered',
    fields: ['birthday'],
    medium: 'text',
    status: 'pending',
    sent: true,
    sentAt: 1,
    expiresAt: 2,
  };

  beforeEach(() => {
    mockBackendConfigured = true;
    mockFetch.mockReset();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockListInfoRequestsToPoll.mockReset().mockResolvedValue([answeredRow]);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockNoteAssistantAnswerApplied.mockClear();
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({
            ok: true,
            json: async () => ({ status: 'received', answers: { birthday: { month: 1, day: 2 } } }),
          })
        : Promise.resolve({ ok: true }),
    );
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should fire when the answer actually wrote a field to the contact', async () => {
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(true);

    await pullInfoRequestAnswers();

    expect(mockNoteAssistantAnswerApplied).toHaveBeenCalledTimes(1);
  });

  it('should stay silent when the answer closed the request but changed nothing', async () => {
    // Every returned field was manually protected (or arrived empty), so the request retires without
    // the contact changing. There is no moment here worth spending an ask on.
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(false);

    await pullInfoRequestAnswers();

    expect(mockNoteAssistantAnswerApplied).not.toHaveBeenCalled();
  });

  it('should stay silent while the friend has not answered yet', async () => {
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(true);
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({ ok: true, json: async () => ({ status: 'pending' }) })
        : Promise.resolve({ ok: true }),
    );

    await pullInfoRequestAnswers();

    expect(mockApplyInfoRequestAnswer).not.toHaveBeenCalled();
    expect(mockNoteAssistantAnswerApplied).not.toHaveBeenCalled();
  });
});

describe('startInfoRequestAnswerPolling (re-poll while the app stays open)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should re-invoke the poll on each interval so an answer lands without a foreground cycle', () => {
    // Regression: the poll was only called from the foreground battery (mount +
    // background→active), so a friend answering while the user watched an
    // already-foreground app was never fetched. The interval closes that gap.
    const poll = jest.fn().mockResolvedValue(undefined);

    const stop = startInfoRequestAnswerPolling(INFO_REQUESTS_POLL_INTERVAL_MS, poll);
    expect(poll).not.toHaveBeenCalled();

    jest.advanceTimersByTime(INFO_REQUESTS_POLL_INTERVAL_MS);
    expect(poll).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(INFO_REQUESTS_POLL_INTERVAL_MS * 2);
    expect(poll).toHaveBeenCalledTimes(3);

    stop();
  });

  it('should stop polling once the returned cleanup runs', () => {
    const poll = jest.fn().mockResolvedValue(undefined);

    const stop = startInfoRequestAnswerPolling(INFO_REQUESTS_POLL_INTERVAL_MS, poll);
    jest.advanceTimersByTime(INFO_REQUESTS_POLL_INTERVAL_MS);
    expect(poll).toHaveBeenCalledTimes(1);

    stop();
    jest.advanceTimersByTime(INFO_REQUESTS_POLL_INTERVAL_MS * 5);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});

describe('pullInfoRequestAnswers aborts the batch on a transport failure', () => {
  const pendingRow = (n: number) => ({
    id: `ir${n}`,
    personId: `p${n}`,
    token: `tok_${n}`,
    fields: ['birthday'],
    medium: 'text',
    status: 'pending',
    sent: true,
    sentAt: 1,
    expiresAt: 2,
  });

  beforeEach(() => {
    mockBackendConfigured = true;
    mockFetch.mockReset();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockListInfoRequestsToPoll.mockReset().mockResolvedValue([]);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestDead.mockReset().mockResolvedValue(undefined);
    mockGetPerson.mockReset().mockResolvedValue(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should stop after the first thrown fetch instead of hitting every pending request', async () => {
    // Many pending requests + a fetch that throws like a TLS/cert rejection does.
    // Without the circuit-breaker this fired one failed request PER pending row
    // (the ~5/sec ERR_CERT_AUTHORITY_INVALID flood on an SSL-inspected network).
    mockListInfoRequestsToPoll.mockResolvedValue([1, 2, 3, 4, 5].map(pendingRow));
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    await pullInfoRequestAnswers();

    const fetchCalls = mockFetch.mock.calls.length;

    expect(fetchCalls).toBe(1);
  });

  it('should keep polling the remaining requests when one returns a non-OK response', async () => {
    // A per-request transient HTTP error (e.g. a 5xx) must NOT abort the batch —
    // only a thrown/transport failure does. (A 404 is handled separately below.)
    mockListInfoRequestsToPoll.mockResolvedValue([1, 2, 3].map(pendingRow));
    mockFetch.mockResolvedValue({ ok: false, status: 500 });

    await pullInfoRequestAnswers();

    const fetchCalls = mockFetch.mock.calls.length;

    expect(fetchCalls).toBe(3);
  });
});

describe('pullInfoRequestAnswers retires (does not re-poll) a dead 404 token', () => {
  const deadRow = {
    id: 'ir_dead',
    personId: 'p_dead',
    token: 'deadtoken000000000000',
    fields: ['birthday'],
    medium: 'text',
    status: 'pending',
    sent: true,
    sentAt: 1,
    expiresAt: Date.now() + 60_000,
  };

  // Route each mocked call by URL + method so we can independently drive the
  // answer GET (404), the re-mint POST, and the public verify GET.
  const routed = (opts: { mint: unknown; verify: unknown }) => (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (String(url).endsWith('/mint') && method === 'POST') return Promise.resolve(opts.mint);
    if (String(url).endsWith('/answer')) return Promise.resolve({ ok: false, status: 404 });
    // Bare `/api/friend-update/:token` (no suffix) is the public verify GET.
    return Promise.resolve(opts.verify);
  };

  beforeEach(() => {
    mockBackendConfigured = true;
    mockDisplayName = 'Ryan';
    mockFetch.mockReset();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockListInfoRequestsToPoll.mockReset().mockResolvedValue([deadRow]);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestDead.mockReset().mockResolvedValue(undefined);
    mockGetPerson.mockReset().mockResolvedValue({ id: 'p_dead', name: 'Sam Rivera' });
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should REPAIR a dead token when the re-mint lands (no dead-marking)', async () => {
    // 404 on /answer, but the re-mint of the SAME token succeeds → the friend's
    // existing link is now live, so the row stays pending for the next poll.
    mockFetch.mockImplementation(routed({ mint: { ok: true }, verify: { ok: false, status: 404 } }));

    await pullInfoRequestAnswers();

    const mintCall = mockFetch.mock.calls.find(
      ([url, init]) => String(url).endsWith('/mint') && (init as RequestInit)?.method === 'POST',
    );
    expect(mintCall).toBeDefined();
    expect(mockMarkInfoRequestDead).not.toHaveBeenCalled();
  });

  it('should mark a dead token dead when the re-mint cannot register it', async () => {
    // Re-mint fails AND the public verify still 404s → the link is unrepairable,
    // so the row is retired (`dead`) and will no longer be polled.
    mockFetch.mockImplementation(
      routed({ mint: { ok: false, status: 500 }, verify: { ok: false, status: 404 } }),
    );

    await pullInfoRequestAnswers();

    expect(mockMarkInfoRequestDead).toHaveBeenCalledWith('deadtoken000000000000');
  });

  it('should mark dead without a re-mint attempt when the user has no display name', async () => {
    // Without a requester name the backend would 400 the mint, so we can't even
    // attempt a repair — the row is retired straight away (never POST /mint).
    mockDisplayName = '';
    mockFetch.mockImplementation(routed({ mint: { ok: true }, verify: { ok: false, status: 404 } }));

    await pullInfoRequestAnswers();

    const mintCall = mockFetch.mock.calls.find(
      ([url, init]) => String(url).endsWith('/mint') && (init as RequestInit)?.method === 'POST',
    );
    expect(mintCall).toBeUndefined();
    expect(mockMarkInfoRequestDead).toHaveBeenCalledWith('deadtoken000000000000');
  });

  it('should NOT mark dead a genuine not-answered-yet request (200 pending)', async () => {
    // The normal waiting case: a registered token returns 200 {status:'pending'}
    // (NOT a 404). It must keep polling and never be retired.
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({ ok: true, status: 200, json: async () => ({ status: 'pending' }) })
        : Promise.resolve({ ok: true }),
    );

    await pullInfoRequestAnswers();

    expect(mockMarkInfoRequestDead).not.toHaveBeenCalled();
    expect(mockApplyInfoRequestAnswer).not.toHaveBeenCalled();
  });
});

describe('pullInfoRequestAnswers retires a 410 (expired) token — no re-mint', () => {
  const expiredRow = {
    id: 'ir_exp',
    personId: 'p_exp',
    token: 'expiredtoken000000000',
    fields: ['birthday'],
    medium: 'text',
    status: 'pending',
    sent: true,
    sentAt: 1,
    // Not yet locally past expiry (so it survives the age-out pre-pass) — the
    // BACKEND is the one calling it expired via 410.
    expiresAt: Date.now() + 60_000,
  };

  beforeEach(() => {
    mockBackendConfigured = true;
    mockDisplayName = 'Ryan';
    mockFetch.mockReset();
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockListInfoRequestsToPoll.mockReset().mockResolvedValue([expiredRow]);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestDead.mockReset().mockResolvedValue(undefined);
    mockGetPerson.mockReset().mockResolvedValue({ id: 'p_exp', name: 'Sam Rivera' });
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should mark the row expired and NOT re-mint when /answer returns 410', async () => {
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({ ok: false, status: 410 })
        : Promise.resolve({ ok: true }),
    );

    await pullInfoRequestAnswers();

    expect(mockMarkInfoRequestExpired).toHaveBeenCalledWith('expiredtoken000000000');
    // 410 is terminal-by-age — never re-mint (that would register a link the
    // friend was never given) and never mark `dead` (it's expired, not missing).
    expect(mockMarkInfoRequestDead).not.toHaveBeenCalled();
    const mintCall = mockFetch.mock.calls.find(
      ([url, init]) => String(url).endsWith('/mint') && (init as RequestInit)?.method === 'POST',
    );
    expect(mintCall).toBeUndefined();
  });
});

describe('pullInfoRequestAnswers bounds work per cycle + advances across cycles', () => {
  const CAP = INFO_REQUESTS_MAX_POLL_PER_CYCLE;
  const rowsFrom = (start: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `ir_${start + i}`,
      personId: `p_${start + i}`,
      token: `tok_${start + i}`,
      fields: ['birthday'],
      medium: 'text',
      status: 'pending',
      sent: true,
      sentAt: start + i,
      expiresAt: Date.now() + 60_000,
    }));

  beforeEach(() => {
    mockBackendConfigured = true;
    mockDisplayName = 'Ryan';
    mockFetch.mockReset();
    // Throttle always allows a pull so we can drive two cycles back to back.
    mockGetSetting.mockReset().mockResolvedValue(undefined);
    mockSetSetting.mockReset().mockResolvedValue(undefined);
    mockExpireStale.mockReset().mockResolvedValue(0);
    mockMarkInfoRequestsChecked.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestExpired.mockReset().mockResolvedValue(undefined);
    mockApplyInfoRequestAnswer.mockReset().mockResolvedValue(undefined);
    mockMarkInfoRequestDead.mockReset().mockResolvedValue(undefined);
    mockGetPerson.mockReset().mockResolvedValue(undefined);
    // A registered-but-unanswered response, so no row is retired and the backlog
    // stays at full size across cycles — the poll cap is the ONLY thing bounding
    // the request count.
    mockFetch.mockImplementation((url: string) =>
      String(url).endsWith('/answer')
        ? Promise.resolve({ ok: true, status: 200, json: async () => ({ status: 'pending' }) })
        : Promise.resolve({ ok: true }),
    );
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should request the batch capped at INFO_REQUESTS_MAX_POLL_PER_CYCLE', async () => {
    // The repository enforces the LIMIT; here we prove the poll passes the cap and
    // fires exactly one /answer request per returned row (never more than the cap).
    mockListInfoRequestsToPoll.mockResolvedValue(rowsFrom(1, CAP));

    await pullInfoRequestAnswers();

    expect(mockListInfoRequestsToPoll).toHaveBeenCalledWith(CAP, expect.any(Number));
    const answerCalls = mockFetch.mock.calls.filter(([url]) => String(url).endsWith('/answer'));
    expect(answerCalls).toHaveLength(CAP);
    // Every reached token is stamped checked so the next cycle rotates past it.
    expect(mockMarkInfoRequestsChecked).toHaveBeenCalledWith(
      rowsFrom(1, CAP).map((r) => r.token),
      expect.any(Number),
    );
  });

  it('should advance to the NEXT batch on the following cycle (round-robin drain)', async () => {
    // The repository returns the oldest-checked CAP rows; simulate its rotation by
    // handing back batch A first, then batch B (the rows A pushed to the back).
    mockListInfoRequestsToPoll
      .mockResolvedValueOnce(rowsFrom(1, CAP))
      .mockResolvedValueOnce(rowsFrom(CAP + 1, CAP));

    await pullInfoRequestAnswers();
    const cycle1 = mockFetch.mock.calls
      .filter(([url]) => String(url).endsWith('/answer'))
      .map(([url]) => String(url));
    mockFetch.mockClear();

    await pullInfoRequestAnswers();
    const cycle2 = mockFetch.mock.calls
      .filter(([url]) => String(url).endsWith('/answer'))
      .map(([url]) => String(url));

    expect(cycle1).toHaveLength(CAP);
    expect(cycle2).toHaveLength(CAP);
    // Disjoint batches → the backlog drains forward instead of re-hitting the head.
    expect(cycle1.some((u) => u.includes('/tok_1/'))).toBe(true);
    expect(cycle2.some((u) => u.includes(`/tok_${CAP + 1}/`))).toBe(true);
    expect(cycle2.some((u) => u.includes('/tok_1/'))).toBe(false);
  });
});

describe('mintInfoRequest transport (bridge on desktop vs direct on native)', () => {
  const params = {
    token: 'tok123456789012345678',
    ownerRef: 'anon',
    requesterName: 'Ryan',
    fields: ['birthday'] as const,
    expiresAt: Date.now() + 1000,
  };

  beforeEach(() => {
    mockBackendConfigured = true;
    mockFetch.mockReset();
    setPlatform(undefined);
    setRelayBridge(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should route the mint through the desktop main-process bridge on the desktop shell', async () => {
    const bridge = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, statusText: 'OK', body: '{}' });
    setPlatform('web');
    setRelayBridge(bridge);

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('ok');
    // The bridge carried it — the webview's own (proxy-blocked) fetch was NOT used.
    expect(mockFetch).not.toHaveBeenCalled();
    expect(bridge).toHaveBeenCalledTimes(1);
    const [url] = bridge.mock.calls[0] as [string];
    expect(url).toBe('https://thedunbar.app/api/friend-update/mint');
  });

  it('should use the direct fetch on native (no desktop bridge)', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('ok');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url] = mockFetch.mock.calls[0] as [string];
    expect(url).toBe('https://thedunbar.app/api/friend-update/mint');
  });
});

describe('mintInfoRequest reports success/failure (send-path gate)', () => {
  const params = {
    token: 'tok123456789012345678',
    ownerRef: 'anon',
    requesterName: 'Ryan',
    fields: ['birthday'] as const,
    expiresAt: Date.now() + 1000,
  };

  beforeEach(() => {
    mockFetch.mockReset();
    setPlatform(undefined);
    setRelayBridge(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should return "dormant" without touching the network when the backend is off', async () => {
    mockBackendConfigured = false;

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('dormant');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('should return "ok" when the backend accepts the mint', async () => {
    mockBackendConfigured = true;
    mockFetch.mockResolvedValue({ ok: true });

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('ok');
  });

  it('should return "failed" (not swallow) on a non-OK response', async () => {
    mockBackendConfigured = true;
    mockFetch.mockResolvedValue({ ok: false, status: 500 });

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('failed');
  });

  it('should return "failed" (not swallow) on a thrown transport/TLS failure', async () => {
    mockBackendConfigured = true;
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await mintInfoRequest({ ...params, fields: ['birthday'] });

    expect(result).toBe('failed');
  });
});

describe('verifyInfoRequestRegistered', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    setPlatform(undefined);
    setRelayBridge(undefined);
  });

  afterAll(() => {
    mockBackendConfigured = false;
  });

  it('should report true when the public GET resolves (link is live)', async () => {
    mockBackendConfigured = true;
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const ok = await verifyInfoRequestRegistered('tok123456789012345678');

    expect(ok).toBe(true);
    const [url] = mockFetch.mock.calls[0] as [string];
    expect(url).toBe('https://thedunbar.app/api/friend-update/tok123456789012345678');
  });

  it('should report false when the token is not registered (404)', async () => {
    mockBackendConfigured = true;
    mockFetch.mockResolvedValue({ ok: false, status: 404 });

    const ok = await verifyInfoRequestRegistered('deadtoken0000000000000');

    expect(ok).toBe(false);
  });

  it('should report false on a thrown transport failure', async () => {
    mockBackendConfigured = true;
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const ok = await verifyInfoRequestRegistered('tok123456789012345678');

    expect(ok).toBe(false);
  });

  it('should report true (nothing to verify) when the backend is dormant', async () => {
    mockBackendConfigured = false;

    const ok = await verifyInfoRequestRegistered('tok123456789012345678');

    expect(ok).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
