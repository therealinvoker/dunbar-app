/**
 * Runtime "which build am I actually running?" diagnostics, read from
 * `expo-updates` (and `expo-constants` for the native app version).
 *
 * WHY this exists: an OTA update can silently succeed or silently fail, and
 * there's no way to tell from the UI which JS bundle a device ended up on. The
 * Settings ▸ About block surfaces the running update's ID / channel / runtime so
 * a value on-device can be cross-referenced against the EAS dashboard.
 *
 * Every read is defensive. In Expo Go and dev clients `expo-updates` is disabled
 * and its accessors can be null OR throw, so `readBuildInfo()` must never let the
 * Settings screen crash — it degrades each field to a null/embedded fallback.
 *
 * App version comes from `expo-constants` (via {@link getDisplayVersion}) rather
 * than `expo-application`, which is not a dependency of this app.
 */

import Constants from 'expo-constants';
import { Platform } from 'react-native';
import * as Updates from 'expo-updates';

import { getDisplayVersion } from './app-version';

/** Normalized, always-safe snapshot of the running build / OTA update. */
export type BuildInfo = {
  /** The applied OTA update's ID, or null when running the embedded bundle. */
  updateId: string | null;
  /** The release channel (e.g. `production`), or null in dev / Expo Go. */
  channel: string | null;
  /** The runtime version the update targets, or null when unavailable. */
  runtimeVersion: string | null;
  /** When the applied update was published, or null for the embedded bundle. */
  createdAt: Date | null;
  /** True when the running bundle is the one embedded in the build (not an OTA). */
  isEmbedded: boolean;
  /** Set only when a bad update was rolled back to the embedded bundle. */
  emergencyLaunchReason: string | null;
  /** Native app version, with build number when known (e.g. `1.3.1 (42)`). */
  appVersion: string;
};

/**
 * Read a non-empty string accessor, degrading anything else (null, a throw, or a
 * non-string — e.g. the `{}` some update mocks/dev clients hand back) to null.
 */
function readString(read: () => unknown): string | null {
  try {
    const value = read();
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Read a valid Date accessor, degrading anything else to null. */
function readDate(read: () => unknown): Date | null {
  try {
    const value = read();
    return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
  } catch {
    return null;
  }
}

/** Read a boolean accessor, degrading anything else to `fallback`. */
function readBoolean(read: () => unknown, fallback: boolean): boolean {
  try {
    const value = read();
    return typeof value === 'boolean' ? value : fallback;
  } catch {
    return fallback;
  }
}

/** The native app version + build number (when the manifest carries one). */
function readAppVersion(): string {
  const version = getDisplayVersion();
  let build: string | number | null = null;
  try {
    build =
      Platform.OS === 'android'
        ? Constants.expoConfig?.android?.versionCode ?? null
        : Constants.expoConfig?.ios?.buildNumber ?? null;
  } catch {
    build = null;
  }
  const buildStr = typeof build === 'number' ? String(build) : typeof build === 'string' ? build : '';
  return buildStr.length > 0 ? `${version} (${buildStr})` : version;
}

/**
 * Snapshot the running build for display. Never throws: on any platform where
 * updates are disabled (Expo Go / dev), fields degrade to their embedded/null
 * fallbacks rather than surfacing an error.
 */
export function readBuildInfo(): BuildInfo {
  return {
    updateId: readString(() => Updates.updateId),
    channel: readString(() => Updates.channel),
    runtimeVersion: readString(() => Updates.runtimeVersion),
    createdAt: readDate(() => Updates.createdAt),
    // Default to embedded: if the accessor is unavailable we are, by definition,
    // not running a confirmed OTA update.
    isEmbedded: readBoolean(() => Updates.isEmbeddedLaunch, true),
    emergencyLaunchReason: readString(() => Updates.emergencyLaunchReason),
    appVersion: readAppVersion(),
  };
}

/** The Update ID row value — the raw ID, or an "embedded, no OTA" note. */
export function updateIdLabel(info: BuildInfo): string {
  return info.updateId ?? 'Embedded (no OTA)';
}

/** The Source row value — whether the running bundle is embedded or an OTA. */
export function sourceLabel(info: BuildInfo): string {
  return info.isEmbedded ? 'Embedded build' : 'OTA update';
}

/** The Channel row value, with a dev fallback when no channel is set. */
export function channelLabel(info: BuildInfo): string {
  return info.channel ?? 'Development';
}

/** The Runtime version row value, dashed when unknown. */
export function runtimeLabel(info: BuildInfo): string {
  return info.runtimeVersion ?? '—';
}

/** The Update created row value — a readable local date-time, dashed when absent. */
export function createdAtLabel(info: BuildInfo): string {
  if (!info.createdAt) return '—';
  try {
    return info.createdAt.toLocaleString();
  } catch {
    return info.createdAt.toISOString();
  }
}
