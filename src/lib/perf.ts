import { isDebugLoggingEnabled } from '@/lib/debug-flag';

/**
 * Lightweight `[perf]` instrumentation, gated on the SAME `DUNBAR_DEBUG` flag as the rest of the app's
 * diagnostics (see debug-flag.ts). Normal runs pay nothing beyond one flag check; a debug session
 * (`DUNBAR_DEBUG=1 npm start`) prints timing lines. On desktop the app <webview>'s console is forwarded
 * to the main terminal (prefixed `[appview]`, see dunbar-desktop/main.js), so `npm run start:log`
 * captures these — you don't need to open DevTools to read them.
 */

/** Monotonic-ish timestamp in ms. Falls back to Date.now() where `performance` is unavailable. */
export function perfNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Emit `[perf] <label> <elapsed>ms [k=v …]` when debug logging is on. `since` is a {@link perfNow}
 * timestamp captured earlier; `fields` are optional grep-able context (people counts, source, etc.).
 * Silent (and effectively free) when the flag is off.
 */
export function perfLog(label: string, since: number, fields?: Record<string, unknown>): void {
  if (!isDebugLoggingEnabled()) return;
  const ms = Math.round((perfNow() - since) * 10) / 10;
  const tail = fields
    ? ` ${Object.entries(fields)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')}`
    : '';
  console.log(`[perf] ${label} ${ms}ms${tail}`);
}

let longTaskObserverInstalled = false;
/**
 * TEMPORARY (boot-thread-saturation diagnostic): log every >50ms JS long task so a cold-boot +
 * immediate-inbox-open shows what freezes the renderer during the first ~2s (why the inbox's
 * recentDirections invoke can't flush and first paint stalls). `@<startMs>` is relative to the
 * document, so cross-reference with the `[perf] inbox …` marks. Gated on DUNBAR_DEBUG; remove with
 * the rest of the perf instrumentation once the hog is found + deferred.
 */
export function installLongTaskObserver(): void {
  if (longTaskObserverInstalled) return;
  if (!isDebugLoggingEnabled()) return;
  if (typeof PerformanceObserver === 'undefined') return;
  longTaskObserverInstalled = true;
  try {
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        // Chromium longtask entries carry a coarse attribution (which frame/container ran); often
        // just "self", but a same-origin iframe/script shows up here when present.
        const attr = (entry as unknown as { attribution?: { containerType?: string; containerName?: string; containerSrc?: string }[] }).attribution?.[0];
        const where = attr
          ? ` ${attr.containerType ?? ''}${attr.containerName ? `/${attr.containerName}` : ''}${attr.containerSrc ? `/${attr.containerSrc}` : ''}`.trimEnd()
          : '';
        console.log(`[perf] longtask ${Math.round(entry.duration)}ms @${Math.round(entry.startTime)}ms${where}`);
      }
    });
    obs.observe({ entryTypes: ['longtask'] });
  } catch {
    /* longtask entry type unsupported on this engine — diagnostic is best-effort */
  }
}
