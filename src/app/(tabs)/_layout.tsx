import { usePathname } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';

import { GlobalSearch } from '@/components/GlobalSearch';
import { TabBar } from '@/components/TabBar';

export default function TabsLayout() {
  // The Where tab has its own location search + "Friends here" rail, so the
  // global "Search friends & messages" box is redundant there and is hidden on
  // EVERY platform (web/desktop AND native — where it would also cover Where's
  // own full-width search bar). Every other tab keeps the shared global search.
  const pathname = usePathname();
  const onWhere = pathname === '/where' || pathname.startsWith('/where/');
  const hideGlobalSearch = onWhere;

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
