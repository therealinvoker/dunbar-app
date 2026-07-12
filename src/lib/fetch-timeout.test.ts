/// <reference types="jest" />
import { fetchWithTimeout } from './fetch-timeout';

describe('fetchWithTimeout', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('should pass an abort signal to fetch and resolve when it completes in time', async () => {
    let seen: RequestInit | undefined;
    globalThis.fetch = ((_input: string, init?: RequestInit) => {
      seen = init;
      return Promise.resolve({ ok: true } as Response);
    }) as unknown as typeof fetch;

    const res = await fetchWithTimeout('https://x.example/', {}, 1_000);

    expect(res.ok).toBe(true);
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
  });

  it('should abort the request when it exceeds the timeout', async () => {
    globalThis.fetch = ((_input: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      })) as unknown as typeof fetch;

    await expect(fetchWithTimeout('https://x.example/', {}, 10)).rejects.toThrow();
  });

  it('should forward the caller body and method untouched', async () => {
    let seen: RequestInit | undefined;
    globalThis.fetch = ((_input: string, init?: RequestInit) => {
      seen = init;
      return Promise.resolve({ ok: true } as Response);
    }) as unknown as typeof fetch;

    await fetchWithTimeout('https://x.example/', { method: 'POST', body: 'hello' }, 1_000);

    expect(seen?.method).toBe('POST');
    expect(seen?.body).toBe('hello');
  });
});
