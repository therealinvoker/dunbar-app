import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { getSetting, setSetting } from '@/data/repository';
import { isAnalyticsEnabled } from '@/lib/analytics/consent';
import { getPostHog } from '@/lib/analytics/posthog-sdk';
import { BUILTIN_CIRCLE_ORDER, INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { createScreenDwellTracker } from '@/lib/screen-dwell';
import { readBuildInfo } from '@/lib/update-info';

/**
 * Product analytics — the ONE place the app talks to PostHog. Every event, from
 * the "connection interest" waitlist to screen views to the activation funnel,
 * goes through {@link captureEvent}.
 *
 * ── ONE PIPELINE, NOT TWO ───────────────────────────────────────────────────
 * This module used to hold its own transport: a hand-rolled `fetch` POST to
 * PostHog's capture endpoint with a hardcoded project token. It was replaced by
 * `posthog-react-native` rather than kept alongside it, because two pipelines
 * aimed at one project double-count everything and disagree about identity. The
 * SDK wins on the things the hand-rolled path could not do: it queues, batches
 * and retries, where `fetch` was fire-and-forget and silently lost every event
 * sent while the device was offline. That reliability is part of why this native
 * build exists.
 *
 * The token moved with it, from a literal in this file to `expo.extra`
 * (`app.config.js`, overridable per environment via `POSTHOG_PROJECT_TOKEN`) —
 * see `./analytics/posthog-sdk.ts`.
 *
 * ── THE CLIENT IS OFTEN NULL, AND THAT IS NORMAL ────────────────────────────
 * The SDK client is built only once analytics consent has resolved to ON, so
 * `getPostHog()` returns null before that, for an opted-out user, and on any
 * build without a configured token. Every function here treats null as "capture
 * nothing" and returns quietly.
 */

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
 *   - `platform`     — `Platform.OS` ('ios' | 'android' | 'web').
 *   - `app_version`  — the JS bundle's app version (`Constants.expoConfig?.version`).
 *   - `is_desktop`   — true inside the Electron web shell (the app runs as the web export there).
 *   - OTA identity (see {@link otaProperties}) — which JS bundle is actually running.
 *
 * All non-PII. Centralized here so a new dimension is added in one place.
 */
function globalProperties(): Record<string, unknown> {
  return {
    platform: Platform.OS,
    app_version: Constants.expoConfig?.version,
    is_desktop: Platform.OS === 'web',
    ...otaProperties(),
  };
}

/**
 * Which JS bundle this launch is actually running, so old-embedded vs
 * downloaded-OTA is visible in analytics — you can watch an OTA roll out onto
 * cold starts, and segment activation by bundle instead of guessing from the
 * presence of a new event. `app_version` alone can't tell these apart: a store
 * build and every OTA keyed to it share the same version.
 *
 *   - `ota_update_id`      — the applied update's UUID, or null on the embedded bundle.
 *   - `is_embedded_launch` — true until a device cold-starts onto a downloaded OTA.
 *   - `runtime_version`    — the native runtime the bundle targets (e.g. `1.5.0`).
 *   - `update_channel`     — the release channel (e.g. `production`), null in dev.
 *
 * All non-PII. Read through `readBuildInfo`, which is fully defensive on
 * web/desktop and dev clients (where `expo-updates` is disabled) — every field
 * degrades to a null/embedded fallback rather than throwing.
 */
function otaProperties(): Record<string, unknown> {
  const info = readBuildInfo();
  return {
    ota_update_id: info.updateId,
    is_embedded_launch: info.isEmbedded,
    runtime_version: info.runtimeVersion,
    update_channel: info.channel,
  };
}

/**
 * Best-effort PostHog capture. Silent no-op when the user has opted out (see
 * `analytics/consent.ts`), before consent has resolved, or on a build with no
 * configured token — analytics never block or surface errors to the user.
 *
 * DOUBLE-GATED on purpose. `getPostHog()` is already null unless consent opened
 * it, but the consent mirror is re-checked here too so that flipping the toggle
 * off stops capture on the very next call, without depending on the teardown
 * having finished. Cheap, and the gate is the thing that must not have a hole.
 *
 * Still `async` though the SDK's `capture` is synchronous: it awaits the anon id
 * on first use, and the signature is what every `void captureEvent(...)` call
 * site already expects.
 */
export async function captureEvent(
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  if (!isAnalyticsEnabled()) return;
  const client = getPostHog();
  if (!client) return;
  try {
    await identifyAnalyticsUser();
    client.capture(event, { $lib: 'dunbar-app', ...globalProperties(), ...properties });
  } catch {
    // Analytics are best-effort; never block or surface errors to the user.
  }
}

/**
 * Whether this session has already bound the SDK's distinct id to our anon id.
 *
 * Memoized because `identify()` EMITS AN `$identify` EVENT — calling it per
 * capture would double the app's event volume with no added information. Session
 * scope is the right lifetime: the binding lives in the SDK's own persisted
 * state, and a fresh launch re-binds for the cost of one event.
 */
let identified = false;

/**
 * Bind the SDK's distinct id to the app's stable anonymous id, so every event
 * groups under one user. Runs at most once per session, and only on the
 * consented path. A no-op when analytics are off or no client was ever built.
 */
export async function identifyAnalyticsUser(): Promise<void> {
  if (identified || !isAnalyticsEnabled()) return;
  const client = getPostHog();
  if (!client) return;
  try {
    const id = await getOrCreateAnonId();
    // Re-read after the await: the user may have opted out while it was in flight.
    if (!isAnalyticsEnabled()) return;
    identified = true;
    client.identify(id);
  } catch {
    // Best-effort: an un-linked distinct id costs grouping, not correctness.
  }
}

/** TEST-ONLY: forget the session's identify so a fresh one can be asserted on. */
export function __resetAnalyticsIdentityForTests(): void {
  identified = false;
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
  // Advance the dwell tracker: this flushes the PREVIOUS screen's `screen_time` and starts timing the
  // one just navigated to. `screen_view` (above) says WHICH tabs get reached; `screen_time` (here) is
  // what turns that into a "time split between the tabs" measurement.
  screenDwell.enter(screen, Date.now());
}

/**
 * Screen DWELL — the running total of time-on-tab, emitted as `screen_time { screen, seconds }` when a
 * screen is left. `trackScreen` drives the enter/flush; the root layout drives pause/resume with the
 * policy for WHEN the user isn't looking (backgrounded, 60s idle, or the desktop Assistant chrome
 * covering the app view). Each emitted `screen_time` inherits the same globals as any event
 * (`is_desktop`, `platform`, OTA identity) and carries `$screen_name` so it lines up with `screen_view`.
 */
const screenDwell = createScreenDwellTracker((screen, seconds) => {
  void captureEvent('screen_time', { screen, $screen_name: screenName(screen), seconds });
});

/** Pause dwell counting — the user isn't looking (backgrounded, idle, or app view occluded). */
export function pauseScreenDwell(): void {
  screenDwell.pause(Date.now());
}

/** Resume dwell counting on the current screen after a {@link pauseScreenDwell}. */
export function resumeScreenDwell(): void {
  screenDwell.resume(Date.now());
}

/** Emit the current screen's accrued time now (e.g. the desktop window is going away). */
export function flushScreenDwell(): void {
  screenDwell.flush(Date.now());
}

/** TEST-ONLY: clear any in-flight dwell so one test's navigation can't leak into the next. */
export function __resetScreenDwellForTests(): void {
  screenDwell.reset();
}

/**
 * Record an app open. `cold_start` distinguishes a fresh launch from a
 * background→foreground return, so activation can be measured from real opens.
 */
export function trackAppOpened(coldStart: boolean): void {
  void captureEvent('app_opened', { cold_start: coldStart });
}

// ── Product events ───────────────────────────────────────────────────────────
//
// One named function per event, rather than `captureEvent('name', {...})` inline
// in a screen. Three reasons, in order of how much they matter:
//
//   1. The property shape is the privacy surface. A screen has the whole person
//      in scope, so an inline call is one careless spread away from sending a
//      name. A function that takes exactly the scalars it may send cannot.
//   2. They become testable without rendering a screen — including the consent
//      gate, which is the part that must not have a hole.
//   3. The event vocabulary is readable in one place instead of grepped for.
//
// This is the same shape `trackScreen` / `trackAppOpened` above already use.

/** How the user reached out, as recorded on the Today card. */
type ReachOutChannel = 'text' | 'call' | 'email';

/** Where a newly-created contact came from. */
type ContactSource = 'contacts_picker' | 'manual';

/**
 * Which surface an "add someone" launcher / picker was invoked from. A FIXED,
 * non-identifying vocabulary — like {@link circleTier}, it carries no name or
 * per-user id, only which screen the intent came from.
 */
type AddFriendLocation = 'onboarding_connect' | 'circles';
type ContactPickerLocation = 'new_contact' | 'shared_circle';

/**
 * Reduce a circle key to something safe and useful to transmit.
 *
 * The built-in keys are a FIXED, non-identifying vocabulary, so they pass
 * through and analytics can compare "inner" against "network". A user-created
 * circle's key is `circle_<createdAt>_<random>` (see `makeCircleKey`) — opaque,
 * so it carries no name, but it is also unique per user and stamped with a
 * creation time, which makes it a per-user identifier of no analytical value.
 * Those all collapse to the constant `'custom'`: the question these events
 * answer is which TIER a person sits in, never which particular circle.
 */
export function circleTier(circle: string): string {
  const builtin: readonly string[] = [...BUILTIN_CIRCLE_ORDER, INTAKE_CIRCLE_KEY];
  return builtin.includes(circle) ? circle : 'custom';
}

/**
 * The user logged reaching out to someone from the Today card. The activation
 * signal this whole funnel exists to measure.
 */
export function trackReachOutRecorded(channel: ReachOutChannel, circle: string): void {
  void captureEvent('reach_out_recorded', { channel, circle: circleTier(circle) });
}

/**
 * The user created a circle of their own. `cadence_days` is the reach-out
 * interval they chose; the circle's NAME is deliberately not sent.
 */
export function trackCircleCreated(cadenceDays: number): void {
  void captureEvent('circle_created', { cadence_days: cadenceDays });
}

/**
 * The user added a contact. `source` separates the Contacts-picker path from a
 * manual add, which are different amounts of effort and convert differently.
 *
 * A Contacts-picker add is also a genuine ACTIVATION: even a user who denied the
 * bulk Contacts permission can still populate Dunbar by hand-picking people. The
 * activation funnel only treats `source_connect_succeeded` / `import_completed`
 * as success, so those hand-picking users would otherwise show up as drop-offs.
 * We mirror a picker add into `source_connect_succeeded` (source
 * `contacts_picker`) so the funnel counts them as activated. The manual path is
 * left out on purpose — typing a single person in isn't a "connected a source"
 * moment the way pulling someone from the address book is.
 */
export function trackContactCreated(source: ContactSource, circle: string): void {
  void captureEvent('contact_created', { source, circle: circleTier(circle) });
  if (source === 'contacts_picker') {
    void captureEvent('source_connect_succeeded', {
      source: 'contacts_picker',
      added_count: 1,
      updated_count: 0,
    });
  }
}

/**
 * The user tapped the "+ Friend" launcher. This is an INTENT signal — it fires
 * on the tap, BEFORE any contact is saved — so the pair
 * `add_friend_cta_pressed` → `contact_created` measures how many taps of the CTA
 * actually convert. `location` names the surface the launcher sat on; no name or
 * contact detail is ever in scope at tap time.
 */
export function trackAddFriendCtaPressed(location: AddFriendLocation): void {
  void captureEvent('add_friend_cta_pressed', { location });
}

/**
 * The user opened the native iPhone contact picker ("Choose from iPhone
 * Contacts"). An INTENT signal fired on the tap, BEFORE a contact is picked, so
 * `contact_picker_opened` → `contact_created` (source `contacts_picker`)
 * measures the picker abandon rate — the opens that never became an add.
 * `location` names the surface; the picker hands back only the single contact
 * the user taps, so nothing identifying is in scope at open time.
 */
export function trackContactPickerOpened(location: ContactPickerLocation): void {
  void captureEvent('contact_picker_opened', { location });
}
