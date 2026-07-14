import { Tabs } from 'expo-router/js-tabs';

import { TabBar } from '@/components/TabBar';

export default function TabsLayout() {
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
