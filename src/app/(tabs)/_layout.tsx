import { Tabs } from 'expo-router/js-tabs';

import { TabBar } from '@/components/TabBar';
import { isDesktopEmbed } from '@/lib/desktop-embed';

export default function TabsLayout() {
  // Desktop embed only: the bottom-tabs navigator wraps every tab scene in a `Background` painted with
  // the react-navigation theme's opaque `colors.background`, which sits DIRECTLY behind each screen's
  // root and would block the window vibrancy. Make the scene container transparent so the root Stack's
  // slightly-translucent `contentStyle` (windowFrostBg, ~90% opaque — see app/_layout.tsx) is what
  // shows through the empty background. `undefined` on native/standalone web keeps the opaque default.
  const sceneStyle = isDesktopEmbed() ? { backgroundColor: 'transparent' } : undefined;

  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{ headerShown: false, sceneStyle }}>
      {/* Circles is the primary tab and the app's default landing screen. */}
      <Tabs.Screen name="circles" />
      <Tabs.Screen name="today" />
      <Tabs.Screen name="where" />
      <Tabs.Screen name="insights" />
      <Tabs.Screen name="settings" />
    </Tabs>
  );
}
