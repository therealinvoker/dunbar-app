/** Default timeout for user-triggered network fetches (ms). */
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

/**
 * `fetch` with a bounded timeout via `AbortController`. Without it an offline or
 * slow request hangs for the OS TCP timeout (~30-60s); this aborts after
 * `timeoutMs` so the call fails fast. Callers keep their own `.catch` / error
 * handling — an abort surfaces as a rejected promise like any other fetch
 * failure. The timer is always cleared, and any body the caller passes is
 * forwarded untouched.
 */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
