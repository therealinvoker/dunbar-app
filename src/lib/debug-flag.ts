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
 *
 * ON THE PHONE the injected global can't exist — there is no desktop preload — so the SAME flag is also
 * readable from `EXPO_PUBLIC_DUNBAR_DEBUG`, which Expo INLINES into the bundle at build time (that is the
 * only `process.env` a native/web Expo bundle can see at runtime). It is the same one flag with the same
 * name and the same meaning, just delivered by whichever channel the platform has:
 *
 *   desktop:  DUNBAR_DEBUG=1 npm start                (preload injects `globalThis.__dunbarDebug`)
 *   phone:    EXPO_PUBLIC_DUNBAR_DEBUG=1 eas update   (or `... npx expo start`, inlined at build)
 *
 * Because the value is inlined, a build made WITHOUT the variable has the literal `undefined` compiled in,
 * so production pays a single `=== '1'` string compare on the flag read and nothing else.
 */

/** True only when this build/session enabled the `DUNBAR_DEBUG` flag by either channel; false otherwise. */
export function isDebugLoggingEnabled(): boolean {
  if (typeof globalThis !== 'undefined' && (globalThis as { __dunbarDebug?: unknown }).__dunbarDebug === true) {
    return true;
  }
  // Guarded: `process` is absent in some web/worker contexts, and Expo replaces this member expression
  // with a literal at build time, so the lookup can't throw and isn't a runtime env read.
  try {
    return process.env.EXPO_PUBLIC_DUNBAR_DEBUG === '1';
  } catch {
    return false;
  }
}
