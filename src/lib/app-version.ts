/**
 * The user-facing app version string (e.g. the Settings footer).
 *
 * WHY this exists instead of reading `Constants.expoConfig?.version` directly: on the Electron
 * desktop shell the app runs from an EMBEDDED Expo Web export (`dunbar-app/dist`), and that bundle's
 * `Constants.expoConfig` is a manifest JSON baked at export time. If the dist packaged into a desktop
 * build is even slightly stale relative to the shipped version, the footer shows the wrong number
 * (this is exactly how a 1.4.2 desktop build ended up displaying "v1.3.1" — its embedded manifest
 * carried the older `version`). The desktop dist is delivered inside the app, NOT over OTA, so there's
 * no way to correct it after the fact.
 *
 * The desktop MAIN process is the real source of truth (`app.getVersion()`, driven by
 * `dunbar-desktop/package.json`, which `scripts/sync-version.mjs` keeps in lockstep with
 * `expo.version`). The shell's preload (`dunbar-desktop/preload-app.js`) injects that value
 * synchronously as `globalThis.__dunbarAppVersion` BEFORE the app bundle evaluates, so the footer can
 * render the correct version on first paint. On native / standalone web there's no such stale-embed
 * problem, so we fall back to `Constants.expoConfig?.version`. Never throws; degrades to the fallback.
 */

import Constants from 'expo-constants';

import { isDesktopShell } from './desktop-shell';

/** Last-resort version string when neither the desktop bridge nor Constants has a value. */
const FALLBACK_VERSION = '1.0';

/** Read the desktop-injected version (`globalThis.__dunbarAppVersion`), or null when absent/blank. */
function injectedDesktopVersion(): string | null {
  if (typeof globalThis === 'undefined') return null;
  const injected = (globalThis as { __dunbarAppVersion?: unknown }).__dunbarAppVersion;
  return typeof injected === 'string' && injected.length > 0 ? injected : null;
}

/**
 * The version to DISPLAY to the user. On the desktop shell it prefers the real version injected by
 * the shell's preload; everywhere else (and if the injection is somehow missing) it falls back to
 * `Constants.expoConfig?.version`, then to {@link FALLBACK_VERSION}. Never throws.
 */
export function getDisplayVersion(): string {
  if (isDesktopShell()) {
    const injected = injectedDesktopVersion();
    if (injected) return injected;
  }
  return Constants.expoConfig?.version ?? FALLBACK_VERSION;
}
