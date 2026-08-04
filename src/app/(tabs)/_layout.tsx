import { useNavigation, useRoute } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { useEffect, useReducer } from 'react';

import { GlobalSearch } from '@/components/GlobalSearch';
import { TabBar } from '@/components/TabBar';

/** Minimal shape of a React Navigation state we walk to find the focused tab. */
type NavState = {
  index?: number;
  routes?: { name: string; key?: string; state?: NavState }[];
};

/** Focused child route name of a `(tabs)` navigator state (e.g. `where`/`circles`). */
function focusedChild(tabsState: NavState): string | undefined {
  if (!tabsState.routes) return undefined;
  const idx =
    typeof tabsState.index === 'number' ? tabsState.index : tabsState.routes.length - 1;
  return tabsState.routes[idx]?.name;
}

/**
 * The focused tab of THIS `(tabs)` instance, read from the REAL React Navigation
 * state tree (not the router pathname) by locating the layout's OWN route `key`.
 *
 * `usePathname()`/`useSegments()` derive from the router's optimistic/cached route
 * info, which — after `Where → /person/[id] modal → Circles` — lags or still
 * reflects the modal's underlying route, so it reports `/where` while Circles is
 * actually focused. And on desktop, navigating to a tab while a modal is open
 * pushes a NEW `(tabs)` entry (see `router.navigate` in `DesktopNavBridge`), so
 * there can be several `(tabs)` in the stack at once. We therefore key off this
 * exact instance's route — never a sibling `(tabs)` underneath — so each layout
 * gates its search on the tab IT is actually showing.
 */
function focusedTabForKey(state: NavState | undefined, key: string | undefined): string | undefined {
  const find = (s: NavState | undefined): string | undefined => {
    if (!s?.routes) return undefined;
    for (const r of s.routes) {
      if (r.key === key) return r.state ? focusedChild(r.state) : undefined;
      if (r.state) {
        const nested = find(r.state);
        if (nested) return nested;
      }
    }
    return undefined;
  };
  return key ? find(state) : undefined;
}

export default function TabsLayout() {
  // The Where tab has its own location search + "Friends here" rail, so the
  // global "Search friends & messages" box is redundant there and is hidden on
  // EVERY platform (web/desktop AND native — where it would also cover Where's
  // own full-width search bar). Every other tab keeps the shared global search.
  //
  // Decide "is Where the active tab" from the navigator's own focused route, NOT
  // from `usePathname()`: after `Where → /person/[id] modal → Circles` the router's
  // cached/optimistic route info trails the real navigator (it reflects the modal's
  // route or lags on `/where`), which used to leave Circles with no search.
  // `navigation.getState()` here is the root Stack's state; we re-read it on every
  // navigation `state` change and resolve THIS layout's own focused tab from it.
  const navigation = useNavigation();
  const route = useRoute();
  const [, rerenderOnNavChange] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () => navigation.addListener('state', rerenderOnNavChange),
    [navigation],
  );

  const hideGlobalSearch =
    focusedTabForKey(navigation.getState() as NavState, route.key) === 'where';

  return (
    <>
      <Tabs
        tabBar={(props) => <TabBar {...props} />}
        screenOptions={{ headerShown: false }}>
        {/* Circles is the primary tab and the app's default landing screen. */}
        <Tabs.Screen name="circles" />
        <Tabs.Screen name="today" />
        <Tabs.Screen name="where" />
        <Tabs.Screen name="insights" />
        <Tabs.Screen name="settings" />
      </Tabs>
      {/* Global people search, shared across every tab (top-right): an inline
          search box + dropdown on desktop web, a search icon that opens the
          `/search` overlay on native. Rendered as a sibling of the navigator (the
          same pattern the root layout uses for its desktop bridges) so it floats
          above each tab's own header without touching all five screens. Hidden on
          the Where tab (see `hideGlobalSearch`), which has its own location search
          and "Friends here" rail. */}
      {hideGlobalSearch ? null : <GlobalSearch />}
    </>
  );
}
