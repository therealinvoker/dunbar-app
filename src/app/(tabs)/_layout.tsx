import { usePathname } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';

import { GlobalSearch } from '@/components/GlobalSearch';
import { TabBar } from '@/components/TabBar';

export default function TabsLayout() {
  // The Where tab has its own map-scoped "Search by person, place" input and a
  // "Friends here" rail; the global "Search friends & messages" box collides with
  // them, so hide it on Where only. Other tabs keep the shared global search.
  const pathname = usePathname();
  const onWhere = pathname === '/where' || pathname.startsWith('/where/');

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
      {/* Global people search, shared across every tab EXCEPT Where (top-right): an
          inline search box + dropdown on desktop web, a search icon that opens the
          `/search` overlay on native. Rendered as a sibling of the navigator (the
          same pattern the root layout uses for its desktop bridges) so it floats
          above each tab's own header without touching all five screens. */}
      {onWhere ? null : <GlobalSearch />}
    </>
  );
}
