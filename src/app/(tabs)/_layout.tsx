import { usePathname } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { Platform } from 'react-native';

import { GlobalSearch } from '@/components/GlobalSearch';
import { TabBar } from '@/components/TabBar';

export default function TabsLayout() {
  // The Where tab has its own map-scoped "Search by person, place" input. On
  // NATIVE that input is a full-width bar under the header, so the floating
  // search glyph would sit on top of it — hide the global search on Where there.
  // On WEB/DESKTOP the global "Search friends & messages" box is the persistent
  // top-right chrome the desktop relies on (Where is the desktop's full-bleed map
  // view), so it MUST stay — it clears the Where input (left) and the "Friends
  // here" rail is nudged down to clear it (see `where.tsx`). Every other tab keeps
  // the shared global search on both platforms.
  const pathname = usePathname();
  const onWhere = pathname === '/where' || pathname.startsWith('/where/');
  const hideGlobalSearch = Platform.OS !== 'web' && onWhere;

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
          NATIVE Where only (see `hideGlobalSearch`), where it would cover Where's
          own full-width search bar. */}
      {hideGlobalSearch ? null : <GlobalSearch />}
    </>
  );
}
