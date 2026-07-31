/**
 * Transport shim for the shared-circle relay client.
 *
 * On the DESKTOP web build the app runs as Expo Web inside an Electron
 * `<webview>` (Chromium). When the user's network runs a TLS-inspection proxy,
 * Chromium rejects the proxy's re-signed cert for `thedunbar.app`, so EVERY
 * relay `fetch` from the webview fails at the TLS layer — a circle create/invite
 * never reaches the relay and nothing persists ("Couldn't create the invite").
 * The Electron MAIN process (plain Node) uses the system trust store, so its
 * `fetch` succeeds where the webview's does not (exactly like `curl`/Node on the
 * same machine). The desktop preload therefore exposes
 * `window.__dunbarRelayFetch` — a bridge that runs the request in main and
 * returns a serializable response.
 *
 * {@link relayFetch} prefers that bridge when present (desktop web build only,
 * mirroring `messages-bridge.ts`'s `window.__dunbar*` pickup) and otherwise
 * falls back to the normal {@link fetchWithTimeout}, so real mobile and plain
 * web are unchanged. The bridge's `{ status, statusText, body }` is rebuilt into
 * a standard `Response` so every relay-client call site (`res.ok`, `res.json()`,
 * `res.text()`) works identically on either path. A transport failure (the
 * bridge signalling status 0 / an `error`) THROWS, so the relay client's
 * existing best-effort `try/catch` resolves it to `false`/`null` just as a failed
 * `fetch` would.
 */

import { Platform } from 'react-native';

import { fetchWithTimeout } from '@/lib/fetch-timeout';

/** The response envelope the desktop bridge resolves with (IPC-serializable). */
export type DesktopRelayResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  body: string;
  error?: string;
};

/** The request init the desktop bridge accepts (a plain, serializable subset). */
export type DesktopRelayInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

/** The global the Electron preload installs on the desktop web build. */
export type DesktopRelayFetch = (
  url: string,
  init?: DesktopRelayInit,
) => Promise<DesktopRelayResponse>;

/**
 * The desktop-only relay-fetch bridge, or `null` everywhere else (native app and
 * plain browser export have no host bridge). Web-only, matching how `db.ts` /
 * `messages-bridge.ts` pick up their `window.__dunbar*` globals.
 */
export function getDesktopRelayFetch(): DesktopRelayFetch | null {
  if (Platform.OS !== 'web') return null;
  const fn = (globalThis as { __dunbarRelayFetch?: DesktopRelayFetch }).__dunbarRelayFetch;
  return typeof fn === 'function' ? fn : null;
}

/** Normalize a `HeadersInit` into the plain `Record<string,string>` the bridge accepts. */
function toPlainHeaders(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  if (headers instanceof Headers) {
    const out: Record<string, string> = {};
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...(headers as Record<string, string>) };
}

/**
 * A statuses-aware {@link Response} builder. The `Response` constructor rejects a
 * body on 204/304 and only accepts a 200–599 status, so we pass a null body for
 * those no-body statuses (the relay never uses them for the calls routed here).
 */
function responseFromBridge(result: DesktopRelayResponse): Response {
  const bodyAllowed = result.status !== 204 && result.status !== 304;
  return new Response(bodyAllowed ? (result.body ?? '') : null, {
    status: result.status,
    statusText: result.statusText ?? '',
  });
}

/**
 * `fetch` for the relay client. Routes through the desktop main-process bridge
 * when it is installed (desktop web build), otherwise uses {@link fetchWithTimeout}.
 * Returns a standard `Response`; throws on a bridge transport failure so callers'
 * best-effort `try/catch` treats it exactly like a failed `fetch`.
 */
export async function relayFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const bridge = getDesktopRelayFetch();
  if (!bridge) {
    // Low-noise diagnostic (forwarded to the desktop terminal as `[appview] …`): on the desktop web
    // build a missing bridge means detection/preload wiring is broken and we're about to hit the
    // webview's own (possibly proxy-blocked) fetch — the exact thing the bridge exists to avoid.
    if (Platform.OS === 'web') console.log(`[relay-fetch] no desktop bridge, using webview fetch: ${input}`);
    return fetchWithTimeout(input, init);
  }

  console.log(`[relay-fetch] via desktop bridge: ${input}`);
  const result = await bridge(input, {
    method: typeof init.method === 'string' ? init.method : 'GET',
    headers: toPlainHeaders(init.headers),
    body: typeof init.body === 'string' ? init.body : undefined,
  });

  // A missing/invalid status (0) means the request never completed in main
  // (TLS rejection, DNS, timeout). Throw so the relay client's `catch` maps it
  // to `false`/`null`, identical to a rejected `fetch`.
  if (!result || typeof result.status !== 'number' || result.status < 200 || result.status > 599) {
    throw new Error(result?.error || 'relay bridge transport failure');
  }
  return responseFromBridge(result);
}
