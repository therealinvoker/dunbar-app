import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useReducer } from 'react';

import { isDebugLoggingEnabled } from '@/lib/debug-flag';

import { GlobalSearch } from './GlobalSearch';

/** The one tab that suppresses the global search (it has its own location search + rail). */
export const SEARCHLESS_TAB = 'where';

/** Minimal React Navigation state shape we walk to find the globally-focused tab. */
export type NavState = {
  type?: string;
  index?: number;
  routes?: { name: string; key?: string; state?: NavState }[];
};

type ContainerRef = {
  getRootState?: () => NavState | undefined;
  addListener?: (type: 'state', cb: () => void) => (() => void) | undefined;
} | null;

/**
 * Name of the tab the user is CURRENTLY looking at, or `undefined` when the active
 * surface is NOT a tab screen (a modal like `/person/[id]`, an onboarding/index
 * route, or a `(tabs)` navigator whose children haven't initialized yet).
 *
 * We follow the FOCUSED route at each level down to the leaf, then look at the
 * leaf's PARENT navigator type: expo-router's `(tabs)` navigator has
 * `type: 'tab'`, and every navigator above it is a `'stack'`. So:
 *   - a plain tab  → leaf's parent is the tab navigator → returns the tab name;
 *   - a modal/overlay pushed on top of the tabs → leaf is a stack child → `undefined`;
 *   - onboarding / index / a not-yet-initialized `(tabs)` → `undefined`.
 *
 * Crucially this is a SINGLE source of truth taken from the GLOBALLY-focused path,
 * so it does not matter how many `(tabs)` entries are stacked in the root stack
 * (desktop `router.navigate('/<tab>')` from under a `/person/[id]` modal pushes a
 * NEW `(tabs)` — see `DesktopNavBridge`): we always resolve to the tab actually on
 * screen. This replaces the old per-`(tabs)`-instance, route-key gating that
 * resolved to the wrong (stale `where`) instance on the destination tab.
 */
export function activeTabName(state: NavState | undefined): string | undefined {
  let s: NavState | undefined = state;
  let leafName: string | undefined;
  let leafParentType: string | undefined;
  // Bounded walk (guards against any pathological cycle in the state tree).
  for (let depth = 0; depth < 32 && s?.routes && typeof s.index === 'number'; depth++) {
    const route = s.routes[s.index];
    if (!route) break;
    leafName = route.name;
    leafParentType = s.type;
    s = route.state;
  }
  return leafParentType === 'tab' ? leafName : undefined;
}

/** Compact `type#index[*focused,…]` rendering of a nav state tree, for debug logs. */
function compactNavTree(s: NavState | undefined): string {
  if (!s?.routes) return '∅';
  const kids = s.routes
    .map((r, i) => `${i === s.index ? '*' : ''}${r.name}${r.state ? `{${compactNavTree(r.state)}}` : ''}`)
    .join(',');
  return `${s.type ?? '?'}#${s.index}[${kids}]`;
}

/**
 * Reactively resolve the globally-focused tab from the ROOT navigator.
 *
 * We read the FULL, resolved state via the navigation CONTAINER ref's
 * `getRootState()`. This matters: the host is mounted as a sibling of the root
 * `<Stack>`, so a plain `useNavigation()` there resolves to the container, whose
 * aggregated `getState()` holds a STALE/partial copy of the nested navigators
 * (their `index` is `undefined` and their route lists are half-built) — walking
 * that yields `undefined` and the search never shows. `getRootState()` instead
 * returns the canonical current tree react-navigation uses for the URL, with tab
 * indices resolved. We subscribe to the container's `'state'` event to re-render
 * on ANY navigation change — including a `router.navigate` between tabs while (or
 * after) a `/person/[id]` modal is open.
 */
export function useActiveTabName(): string | undefined {
  const containerRef = useNavigationContainerRef() as unknown as ContainerRef;
  const [, forceRerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const unsubscribe = containerRef?.addListener?.('state', forceRerender);
    // Re-read the root state once, now that this effect has run. This closes a
    // desktop-web initial-mount RACE: the navigation container attaches and emits
    // its FIRST `state` as part of the <Stack> subtree's commit, which — for a
    // later sibling like this host — happens BEFORE this effect subscribes. So the
    // host's first render saw a not-yet-attached ref (`getRootState()` → undefined)
    // and, having missed that initial emit, would stay hidden FOREVER unless the
    // user navigated (no further `state` event otherwise). Forcing one re-render
    // after the ref is attached re-reads the now-resolved tree, so the search shows
    // on first paint. Native was unaffected but this is equally correct there.
    forceRerender();
    return () => unsubscribe?.();
  }, [containerRef]);

  const rootState = containerRef?.getRootState?.();
  const active = activeTabName(rootState);

  if (isDebugLoggingEnabled()) {
    // Desktop-only diagnostic (enable with `DUNBAR_DEBUG=1 npm start`; off-desktop
    // `globalThis.__dunbarDebug` is undefined so this stays silent — see debug-flag.ts).
    // Confirms, on the real Electron build, exactly which tab the focused-leaf walk
    // resolves to and the true root state shape after `Where → /person/[id] →
    // navigate('/<tab>')`, so we can see if a tab switch ever fails to re-resolve.
    console.log(
      `[global-search] activeTab=${active ?? 'none'} show=${
        active !== undefined && active !== SEARCHLESS_TAB
      } root=${compactNavTree(rootState)}`,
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
