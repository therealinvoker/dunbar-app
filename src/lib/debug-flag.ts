/**
 * Dev-only verbose logging flag for the app, mirrored from the desktop shell.
 *
 * The Expo Web bundle can't read `process.env` at runtime, so the desktop shell's preload
 * (dunbar-desktop/preload-app.js) injects `globalThis.__dunbarDebug` — from the SAME `DUNBAR_DEBUG` env
 * var the desktop main process reads (dunbar-desktop/lib/debugFlag.js) — BEFORE the app bundle
 * evaluates, exactly how it injects `__dunbarAppVersion` (see app-version.ts). Dev-only diagnostics
 * (e.g. the `[linkedin-geo] resolve` trace in where.tsx) gate on this so a normal desktop `npm start`
 * stays quiet unless launched with `DUNBAR_DEBUG=1 npm start`. Off-desktop (standalone web / native)
 * the global is undefined, so this returns false and those logs stay silent. Never throws.
 */

/** True only when the desktop shell injected a truthy `globalThis.__dunbarDebug`; false everywhere else. */
export function isDebugLoggingEnabled(): boolean {
  if (typeof globalThis === 'undefined') return false;
  return (globalThis as { __dunbarDebug?: unknown }).__dunbarDebug === true;
}
