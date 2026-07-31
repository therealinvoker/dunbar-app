/// <reference types="jest" />

// `relayFetch` prefers the desktop main-process bridge (`window.__dunbarRelayFetch`) when it is
// installed on the web build and otherwise falls back to `fetchWithTimeout`. We mock both the timeout
// wrapper and `Platform.OS` so we can assert each branch without a real network or Electron host.

const mockFetchWithTimeout = jest.fn();
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetchWithTimeout(...args),
}));

jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return (globalThis as { __mockPlatformOS?: string }).__mockPlatformOS ?? 'web';
    },
  },
}));

/* eslint-disable import/first */
import { getDesktopRelayFetch, relayFetch } from './relay-fetch';

type MutableGlobal = {
  __mockPlatformOS?: string;
  __dunbarRelayFetch?: unknown;
};

function setPlatform(os: string): void {
  (globalThis as MutableGlobal).__mockPlatformOS = os;
}

function setBridge(fn: unknown): void {
  if (fn === undefined) {
    delete (globalThis as MutableGlobal).__dunbarRelayFetch;
  } else {
    (globalThis as MutableGlobal).__dunbarRelayFetch = fn;
  }
}

beforeEach(() => {
  mockFetchWithTimeout.mockReset();
  setPlatform('web');
  setBridge(undefined);
});

afterEach(() => {
  delete (globalThis as MutableGlobal).__mockPlatformOS;
  delete (globalThis as MutableGlobal).__dunbarRelayFetch;
});

describe('getDesktopRelayFetch', () => {
  it('should return the bridge on the web build when installed', () => {
    const fn = jest.fn();
    setBridge(fn);

    const bridge = getDesktopRelayFetch();

    expect(bridge).toBe(fn);
  });

  it('should return null on native even when a global is present', () => {
    setPlatform('ios');
    setBridge(jest.fn());

    const bridge = getDesktopRelayFetch();

    expect(bridge).toBeNull();
  });

  it('should return null on web when no bridge is installed', () => {
    const bridge = getDesktopRelayFetch();

    expect(bridge).toBeNull();
  });
});

describe('relayFetch', () => {
  it('should fall back to fetchWithTimeout when no desktop bridge is present', async () => {
    const fallbackResponse = { ok: true, status: 200 } as Response;
    mockFetchWithTimeout.mockResolvedValue(fallbackResponse);
    const init = { method: 'POST', body: '{"a":1}' };

    const res = await relayFetch('https://relay.test/api/circle/create', init);

    expect(res).toBe(fallbackResponse);
    expect(mockFetchWithTimeout).toHaveBeenCalledWith('https://relay.test/api/circle/create', init);
  });

  it('should route through the desktop bridge and rebuild a Response', async () => {
    const bridge = jest.fn().mockResolvedValue({
      ok: true,
      status: 201,
      statusText: 'Created',
      body: '{"ok":true,"circleId":"c1"}',
    });
    setBridge(bridge);

    const res = await relayFetch('https://relay.test/api/circle/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"circleId":"c1"}',
    });
    const parsed = await res.json();

    expect(mockFetchWithTimeout).not.toHaveBeenCalled();
    expect(bridge).toHaveBeenCalledWith('https://relay.test/api/circle/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"circleId":"c1"}',
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(201);
    expect(parsed).toEqual({ ok: true, circleId: 'c1' });
  });

  it('should preserve a non-2xx bridge response so callers see res.ok=false', async () => {
    const bridge = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      body: '{"error":"invalid_circle_id"}',
    });
    setBridge(bridge);

    const res = await relayFetch('https://relay.test/api/circle/create', { method: 'POST' });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
  });

  it('should throw when the bridge signals a transport failure (status 0)', async () => {
    const bridge = jest.fn().mockResolvedValue({
      ok: false,
      status: 0,
      statusText: '',
      body: '',
      error: 'self-signed certificate in certificate chain',
    });
    setBridge(bridge);

    await expect(relayFetch('https://relay.test/api/circle/create', { method: 'POST' })).rejects.toThrow(
      'self-signed certificate in certificate chain',
    );
  });

  it('should default method to GET for the bridge when init is omitted', async () => {
    const bridge = jest.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK', body: '{}' });
    setBridge(bridge);

    await relayFetch('https://relay.test/api/circle-invite/t1');

    expect(bridge).toHaveBeenCalledWith('https://relay.test/api/circle-invite/t1', {
      method: 'GET',
      headers: {},
      body: undefined,
    });
  });
});
