import {
  Newsreader_500Medium,
  Newsreader_500Medium_Italic,
  Newsreader_600SemiBold,
  useFonts,
} from '@expo-google-fonts/newsreader';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ImportBanner } from '@/components/ImportBanner';
import { NewPeopleToast } from '@/components/NewPeopleToast';
import { SuccessToast } from '@/components/SuccessToast';
import { initDatabaseSync } from '@/data/init';
import { useIncomingContact } from '@/hooks/use-incoming-contact';
import { useNotificationRouting } from '@/hooks/use-notification-routing';
import { useColors, useIsDark } from '@/hooks/use-theme';
import { resumeCalendarImport } from '@/lib/calendar-sync';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { autoSyncContacts, backfillEphemeralContactPhotos } from '@/lib/scoring';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded] = useFonts({
    Newsreader_500Medium,
    Newsreader_500Medium_Italic,
    Newsreader_600SemiBold,
  });

  const [dbReady] = useState(() => {
    initDatabaseSync();
    return true;
  });

  const ready = loaded && dbReady;
  const colors = useColors();
  const isDark = useIsDark();

  // Import a contact shared in from the iOS Contacts app ("Copy to Dunbar").
  useIncomingContact();

  // Route notification taps: a reach-out nudge opens Today (the app otherwise
  // opens to Circles). Gated on `ready` so the router is mounted first.
  useNotificationRouting(ready);

  useEffect(() => {
    if (ready) SplashScreen.hideAsync();
  }, [ready]);

  // Resume an interrupted calendar import on launch (e.g. the app was closed
  // mid-scan). No-ops unless access was granted and history is still pending.
  useEffect(() => {
    if (ready) resumeCalendarImport();
  }, [ready]);

  // Silently look for newly-added contacts on launch and whenever the app comes
  // back to the foreground. Throttled to once a day inside autoSyncContacts.
  // Also re-schedule the daily nudge so its name-dropped title reflects who is
  // due today — the due-today set drifts day to day, so refreshing on foreground
  // keeps the notification's names current. Guarded by the same
  // background→active transition so it can't reschedule in a tight loop.
  // One-shot photo backfill heals stale cache-path avatars when daily sync is
  // throttled (fire-and-forget; no-ops once photos live in the document dir).
  const appState = useRef(AppState.currentState);
  useEffect(() => {
    if (!ready) return;
    autoSyncContacts();
    backfillEphemeralContactPhotos();
    void syncDailyNudgeFromSettings();
    const sub = AppState.addEventListener('change', (next) => {
      const came = appState.current.match(/inactive|background/) && next === 'active';
      appState.current = next;
      if (came) {
        autoSyncContacts();
        backfillEphemeralContactPhotos();
        void syncDailyNudgeFromSettings();
      }
    });
    return () => sub.remove();
  }, [ready]);

  if (!ready) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
          }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="onboarding" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="person/[id]"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="new-friends"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="drifting"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="duplicates"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="new-contact"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="new-circle"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="manage-circles"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="message-circle"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="message-person"
            options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
          />
        </Stack>
        <ImportBanner />
        <NewPeopleToast />
        <SuccessToast />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
