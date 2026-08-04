import { Tabs } from 'expo-router/js-tabs';

import { TabBar } from '@/components/TabBar';

export default function TabsLayout() {
  // NOTE: the shared top-right "Search friends & messages" box (`GlobalSearch`) is
  // NO LONGER rendered here. It used to be a sibling of `<Tabs>` and gate its own
  // visibility on "is Where the active tab", read from THIS layout instance's
  // navigation state. That was fragile: on desktop, tapping a top-bar tab dispatches
  // `router.navigate('/<tab>')` (see `DesktopNavBridge`), and doing so while a
  // `/person/[id]` modal is open can push a SECOND `(tabs)` entry onto the root
  // stack — so multiple `(tabs)` layouts exist at once and correlating "this
  // instance" to the visible tab (by route key) resolved to the wrong (stale
  // `where`) instance, leaving the destination tab with no search.
  //
  // The search is now mounted ONCE at the root layout (`app/_layout.tsx` →
  // `GlobalSearchHost`) and gated on the GLOBALLY-focused leaf route, which is a
  // single source of truth immune to how many `(tabs)` instances are stacked.
  return (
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
  );
}
