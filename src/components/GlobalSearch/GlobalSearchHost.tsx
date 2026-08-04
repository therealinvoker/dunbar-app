import { useSegments } from 'expo-router';

import { isDebugLoggingEnabled } from '@/lib/debug-flag';

import { GlobalSearch } from './GlobalSearch';

/** The one tab that suppresses the global search (it has its own location search + rail). */
export const SEARCHLESS_TAB = 'where';

/** expo-router group that hosts the five bottom tabs (`src/app/(tabs)/`). */
export const TABS_GROUP = '(tabs)';

/**
 * Name of the tab the user is CURRENTLY looking at, or `undefined` when the active
 * surface is NOT a tab screen (a modal like `/person/[id]`, an onboarding/index
 * route, or a `(tabs)` navigator whose children haven't initialized yet).
 *
 * We derive this from expo-router's `useSegments()` — the segments of the
 * GLOBALLY-focused leaf route, resolved by the router itself for the URL. On a tab
 * screen the segments are `['(tabs)', '<tab>']`; on a modal/overlay pushed over the
 * tabs they are the modal's own segments (e.g. `['person', '[id]']`); onboarding /
 * index / a not-yet-initialized `(tabs)` yield `[]` or a non-tab head. So:
 *   - a plain tab  → `['(tabs)', tab]` → returns the tab name;
 *   - a modal/overlay on top of the tabs → head is not `(tabs)` → `undefined`;
 *   - onboarding / index / uninitialized → `undefined`.
 *
 * Segments are the single, canonical, GLOBALLY-focused path, so it does not matter
 * how many `(tabs)` entries are stacked in the root stack (desktop
 * `router.navigate('/<tab>')` from under a `/person/[id]` modal pushes a NEW
 * `(tabs)` — see `DesktopNavBridge`): we always resolve to the tab actually on
 * screen. This replaces the earlier root-nav-state walk that read the navigation
 * CONTAINER ref's `getRootState()`: on desktop web that returned a PARTIAL root tree
 * (`stack#0[*__root]` with the nested `__root.state` never populated for the host),
 * so the walk resolved to `undefined` and the search stayed hidden everywhere.
 * `useSegments()` is a first-class React-Navigation-context subscription (the same
 * mechanism `usePathname()` uses at the root layout), so it resolves on first paint
 * and re-renders on every navigation without a container-ref race.
 */
export function activeTabFromSegments(segments: readonly string[] | undefined): string | undefined {
  if (!segments || segments[0] !== TABS_GROUP) return undefined;
  const tab = segments[1];
  return typeof tab === 'string' && tab.length > 0 ? tab : undefined;
}

/**
 * Reactively resolve the globally-focused tab from the current route segments.
 *
 * `useSegments()` subscribes to the router's navigation state, so this re-renders
 * on every navigation — including a `router.navigate` between tabs while (or after)
 * a `/person/[id]` modal is open — and, crucially, resolves correctly on the
 * desktop-web first paint (no navigation-container-ref attach race).
 */
export function useActiveTabName(): string | undefined {
  const segments = useSegments() as readonly string[];
  const active = activeTabFromSegments(segments);

  if (isDebugLoggingEnabled()) {
    // Desktop-only diagnostic (enable with `DUNBAR_DEBUG=1 npm start`; off-desktop
    // `globalThis.__dunbarDebug` is undefined so this stays silent — see debug-flag.ts).
    // Confirms, on the real Electron build, exactly which tab the focused-leaf segments
    // resolve to and the true segments after `Where → /person/[id] → navigate('/<tab>')`,
    // so we can see if a tab switch ever fails to re-resolve.
    console.log(
      `[global-search] activeTab=${active ?? 'none'} show=${
        active !== undefined && active !== SEARCHLESS_TAB
      } segments=${JSON.stringify(segments)}`,
    );
  }
  return active;
}

/**
 * ROOT-level host for the global people search. Mounted ONCE as a sibling of the
 * desktop bridges in `app/_layout.tsx` (previously it lived inside `(tabs)/_layout`
 * as a sibling of `<Tabs>`). It decides visibility from the globally-focused tab
 * and renders `GlobalSearch` only when a non-Where tab is the active surface:
 * hidden on Where, on onboarding/index, and whenever a modal/overlay is on top.
 * `GlobalSearch` additionally self-hides while a `SidePanel` overlay is open.
 */
export function GlobalSearchHost() {
  const activeTab = useActiveTabName();
  const show = activeTab !== undefined && activeTab !== SEARCHLESS_TAB;
  if (!show) return null;
  return <GlobalSearch />;
}
