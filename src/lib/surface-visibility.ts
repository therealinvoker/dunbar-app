/**
 * Which SURFACE the user is actually looking at, and whether the app is foregrounded at all — the two
 * facts a reactive loader needs before deciding it is worth recomputing.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────────────────────────────
 * `expo-router/js-tabs` keeps a tab MOUNTED once visited, and every `useDbValue` loader in the mounted
 * tree re-runs on every store bump. So after a user has been to all five tabs, a single bookkeeping
 * write recomputes the Insights stats, the Settings duplicate-cluster scan, the removed-people count,
 * Today's nudges and the Where meet-up grouping — none of which are on screen. The device capture of
 * 2026-08-17 caught exactly that: a bump where the people list itself FOLDED in 0ms still blocked the
 * JS thread for 2,739ms, entirely in loaders whose results nobody could see
 * (`countRemovedPeople` 2126ms, `findDuplicateCandidatesShared` 1821ms, `getInsights` 2465ms,
 * `getTodayData`/`calendarMeetups` 2393ms).
 *
 * ── WHY A MODULE AND NOT `useIsFocused` ─────────────────────────────────────────────────────────────
 * The gate is consumed inside `hooks/use-dunbar-data.ts`, which is imported by screens, components and
 * a lot of suites that render those screens WITHOUT a navigation container. A React-Navigation focus
 * hook throws without that context, so putting one in the shared data layer would make every consumer
 * carry a navigator. Instead a single host with router context ({@link SurfaceVisibilityHost}) PUSHES
 * the focused surface here, and the data layer only ever reads a plain subscribable value.
 *
 * ── FAIL-OPEN IS THE WHOLE SAFETY ARGUMENT ──────────────────────────────────────────────────────────
 * {@link getVisibleSurface} answers `undefined` until a host reports otherwise, and
 * {@link isSurfaceVisible} treats `undefined` as "everything is visible". So anything that has not
 * opted in, has no host mounted (tests, the iMessage extension, a bare component render), or is showing
 * a modal over the tabs behaves EXACTLY as it did before this gate existed. A gate can only ever go
 * wrong by being closed when it should be open, so the default is open.
 */

import { AppState, type AppStateStatus } from 'react-native';

/** The five bottom tabs — the route names under `src/app/(tabs)/`, which is what the host reports. */
export type SurfaceName = 'circles' | 'today' | 'where' | 'insights' | 'settings';

/**
 * The surface currently on screen, or `undefined` for "unknown / not a tab" — onboarding, a
 * `/person/[id]` modal over the tabs, a not-yet-initialized navigator, or simply no host mounted.
 * `undefined` deliberately means "don't gate anything" (see the fail-open note above).
 */
let visibleSurface: SurfaceName | undefined;

const surfaceListeners = new Set<() => void>();

/**
 * Publish the surface the user is looking at. Called by {@link SurfaceVisibilityHost} (the single
 * router-aware publisher) and by tests. Notifies only on an actual change, so a re-render of the host
 * that resolves to the same tab does not bump every gated loader.
 */
export function setVisibleSurface(next: SurfaceName | undefined): void {
  if (visibleSurface === next) return;
  visibleSurface = next;
  surfaceListeners.forEach((l) => l());
}

export function getVisibleSurface(): SurfaceName | undefined {
  return visibleSurface;
}

export function subscribeVisibleSurface(cb: () => void): () => void {
  surfaceListeners.add(cb);
  return () => {
    surfaceListeners.delete(cb);
  };
}

/**
 * Is `surface` on screen right now?
 *
 * - An ungated caller (`undefined`) is always visible — it never opted in.
 * - An unknown active surface (`undefined` published) means every surface is treated as visible, so a
 *   modal over the tabs, onboarding, or a missing host leaves today's behaviour untouched.
 */
export function isSurfaceVisible(
  surface: SurfaceName | undefined,
  active: SurfaceName | undefined,
): boolean {
  if (surface === undefined) return true;
  if (active === undefined) return true;
  return active === surface;
}

/**
 * Is the app foregrounded? `false` only for the states where nothing is on screen at all.
 *
 * `inactive` (the iOS app-switcher / incoming-call sliver) counts as foregrounded on purpose: it is a
 * transient state the user is looking THROUGH, and a screen that goes stale behind it would be visibly
 * wrong the instant it clears. Anything unrecognised also counts as foregrounded — fail open.
 */
export function isForegroundState(state: AppStateStatus | null | undefined): boolean {
  return state !== 'background';
}

let appActive = isForegroundState(AppState.currentState);
const appActiveListeners = new Set<() => void>();

/**
 * Track background/foreground for the whole app once, here, rather than per hook — a subscription per
 * gated loader would mean dozens of `AppState` listeners on a tree that has been to every tab.
 *
 * Registered at module scope because this file is only imported by the data layer, which is loaded for
 * the lifetime of the app; there is no teardown to hook. Guarded so a host without `AppState`
 * (a bare Node test importing the module) degrades to "always foregrounded".
 */
try {
  AppState.addEventListener('change', (next) => {
    const nextActive = isForegroundState(next);
    if (nextActive === appActive) return;
    appActive = nextActive;
    appActiveListeners.forEach((l) => l());
  });
} catch {
  // No AppState on this host — stay permanently "foregrounded" (fail open).
}

export function getAppActive(): boolean {
  return appActive;
}

export function subscribeAppActive(cb: () => void): () => void {
  appActiveListeners.add(cb);
  return () => {
    appActiveListeners.delete(cb);
  };
}

/** Test seam: force the foreground flag and notify subscribers, as an `AppState` change would. */
export function __setAppActiveForTest(next: boolean): void {
  if (appActive === next) return;
  appActive = next;
  appActiveListeners.forEach((l) => l());
}

/** Test seam: back to the launch defaults (unknown surface, foregrounded) with no listeners left over. */
export function __resetSurfaceVisibilityForTest(): void {
  visibleSurface = undefined;
  appActive = true;
  surfaceListeners.clear();
  appActiveListeners.clear();
}
