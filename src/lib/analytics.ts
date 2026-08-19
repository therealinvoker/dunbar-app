import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { getSetting, setSetting } from '@/data/repository';
import { isAnalyticsEnabled } from '@/lib/analytics/consent';
import { fetchWithTimeout } from '@/lib/fetch-timeout';

/**
 * Minimal PostHog analytics over the plain HTTP capture API via `fetch` — no
 * native modules, works on every platform. This is the single place the app
 * talks to PostHog; both the "connection interest" waitlist events and the
 * "request a feature" event flow through {@link captureEvent}.
 *
 * Leave the key empty to keep everything local-only. Swap in
 * `posthog-react-native` later if you want autocapture.
 */
const POSTHOG_HOST = 'https://us.i.posthog.com';
const POSTHOG_API_KEY = 'phc_rnEgWsueGRSG7xEEMUm2wNeTKZu52a47vr79JxZJCfaT';

/** Stable anonymous id so repeat events from one device group under one user. */
export async function getOrCreateAnonId(): Promise<string> {
  const existing = await getSetting('anon_id');
  if (existing) return existing;
  const id = `dev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  await setSetting('anon_id', id);
  return id;
}

/**
 * Properties attached to EVERY event so no call site has to remember them:
 *   - `platform`   — `Platform.OS` ('ios' | 'android' | 'web').
 *   - `app_version`— the JS bundle's app version (`Constants.expoConfig?.version`).
 *   - `is_desktop` — true inside the Electron web shell (the app runs as the web export there).
 *
 * All non-PII. Centralized here so a new dimension is added in one place.
 */
function globalProperties(): Record<string, unknown> {
  return {
    platform: Platform.OS,
    app_version: Constants.expoConfig?.version,
    is_desktop: Platform.OS === 'web',
  };
}

/**
 * Best-effort PostHog capture. Silent no-op without a key, when the user has
 * opted out (see `analytics/consent.ts`), or on network failure — analytics
 * never block or surface errors to the user.
 */
export async function captureEvent(
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  if (!POSTHOG_API_KEY || !isAnalyticsEnabled()) return;
  try {
    const distinctId = await getOrCreateAnonId();
    await fetchWithTimeout(`${POSTHOG_HOST}/i/v0/e/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event,
        distinct_id: distinctId,
        properties: { $lib: 'dunbar-app', ...globalProperties(), ...properties },
        timestamp: new Date().toISOString(),
      }),
    });
  } catch {
    // Analytics are best-effort; never block or surface errors to the user.
  }
}

/**
 * The dynamic route segments whose CONCRETE value must never leave the device:
 * each key is a route folder whose immediately-following segment is a parameter
 * (`person/[id]`, `friend-update/[token]`, …). We map it back to the template
 * name so `screen_view` records `/person/[id]`, never `/person/12345`.
 */
const DYNAMIC_SEGMENT_PARENTS: Record<string, string> = {
  person: 'id',
  'person-overlay': 'id',
  'shared-circle': 'id',
  'friend-update': 'token',
  'circle-invite': 'token',
};

/**
 * Collapse a concrete pathname to its route TEMPLATE, stripping every dynamic id
 * or token so only the shape of the navigation is captured — never a real id.
 * Pure and unit-tested: `/person/123` → `/person/[id]`, tab/onboarding routes
 * pass through unchanged, and any stray numeric segment degrades to `[id]`.
 */
export function normalizeRoute(pathname: string): string {
  if (!pathname) return '/';
  const [rawPath] = pathname.split('?');
  const segments = rawPath.split('/').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const paramName = i > 0 ? DYNAMIC_SEGMENT_PARENTS[segments[i - 1]] : undefined;
    if (paramName) {
      out.push(`[${paramName}]`);
    } else if (/^\d+$/.test(segment)) {
      out.push('[id]');
    } else {
      out.push(segment);
    }
  }
  return `/${out.join('/')}`;
}

/**
 * Human-readable labels for the normalized routes PostHog shows most often, so
 * the "URL / SCREEN" column reads "Today" instead of "/today". Keyed by the
 * GROUP-STRIPPED route (see {@link screenName}) so it matches whether Expo
 * Router hands us `/today` or `/(tabs)/today`.
 */
const SCREEN_LABELS: Record<string, string> = {
  '/': 'Home',
  '/today': 'Today',
  '/circles': 'Circles',
  '/insights': 'Insights',
  '/settings': 'Settings',
  '/person/[id]': 'Person',
};

/** Title-case one route segment: strip `[]`, split on `-`/`_`, capitalize words. */
function titleCaseSegment(segment: string): string {
  return segment
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * A friendly, human-readable name for a normalized route, for PostHog's
 * `$screen_name` (the "URL / SCREEN" column). Expo Router group segments like
 * `(tabs)` are dropped first, then: a curated label if we have one, an
 * `Onboarding: <Step>` label for onboarding routes, otherwise a Title-Cased
 * fallback from the last static segment (parameters like `[id]` are ignored).
 * Pure and unit-tested alongside {@link normalizeRoute}.
 */
export function screenName(route: string): string {
  const segments = route
    .split('/')
    .filter(Boolean)
    .filter((segment) => !(segment.startsWith('(') && segment.endsWith(')')));
  const cleaned = `/${segments.join('/')}`;

  if (SCREEN_LABELS[cleaned]) return SCREEN_LABELS[cleaned];

  if (segments[0] === 'onboarding') {
    const step = segments[1];
    return step ? `Onboarding: ${titleCaseSegment(step)}` : 'Onboarding';
  }

  const named = [...segments].reverse().find((segment) => !segment.startsWith('['));
  return named ? titleCaseSegment(named) : 'Home';
}

/**
 * Record a screen view as its route TEMPLATE only. `screen` carries the route
 * template (no raw ids, tokens or query params ever leave the device) and
 * `$screen_name` carries a human-readable label so PostHog's "URL / SCREEN"
 * column shows real names instead of blanks.
 */
export function trackScreen(pathname: string): void {
  const screen = normalizeRoute(pathname);
  void captureEvent('screen_view', { screen, $screen_name: screenName(screen) });
}

/**
 * Record an app open. `cold_start` distinguishes a fresh launch from a
 * background→foreground return, so activation can be measured from real opens.
 */
export function trackAppOpened(coldStart: boolean): void {
  void captureEvent('app_opened', { cold_start: coldStart });
}
