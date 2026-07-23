import * as Notifications from 'expo-notifications';
import { type Href, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { routeForNotificationResponse } from '@/lib/notification-routing';

/**
 * Route to the right tab when the user taps a notification. Tapping a reach-out
 * nudge opens the Today tab (the app otherwise opens to Circles by default); a
 * nudge carrying a `focusPerson` payload deep-links to that person's Today card.
 *
 * Handles ALL launch states:
 *  - Foreground / background — `addNotificationResponseReceivedListener` fires
 *    for taps while the app is already running.
 *  - Cold start — the tap that launches the app is delivered by the OS *before*
 *    this hook can subscribe (JS boot, font/db load, and the `ready` gate all
 *    run after the response is emitted), so the live listener alone misses it.
 *    We additionally read the retained launch response via
 *    `getLastNotificationResponse()` once `ready`, so a cold-start tap still
 *    routes to Today.
 *
 * A `handledDate` ref (keyed on the notification's delivery timestamp) makes each
 * response route exactly once — so the cold-start read and the live listener
 * can't double-navigate for the same launch tap, and re-renders never replay it.
 * After consuming a cold-start response we clear it, so a later ordinary launch
 * (icon tap, no notification) can't resurface a stale response and fight the
 * default Circles landing. Gated on `ready` so navigation only runs once the
 * router/database are up.
 *
 * No-op on web: `expo-notifications` has no web implementation, so calling any of
 * its methods (e.g. `getLastNotificationResponse`) throws in the web/desktop
 * (Electron) bundle. Notifications aren't a web feature, so the effect early
 * returns before touching the module on web.
 */
export function useNotificationRouting(ready: boolean): void {
  const router = useRouter();
  const handledDate = useRef<number | null>(null);

  const handleResponse = useCallback(
    (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const { date } = response.notification;
      // Skip a response we've already routed for (cold-start read + live listener
      // may both surface the launch tap; re-renders re-run the effect).
      if (handledDate.current === date) return;
      const route = routeForNotificationResponse(response);
      if (!route) return;
      handledDate.current = date;
      // The route is a validated in-app path (a tab route, optionally with a
      // `focusPerson` query), built dynamically, so cast to the typed-routes
      // `Href` for navigation.
      router.navigate(route as Href);
    },
    [router],
  );

  useEffect(() => {
    // expo-notifications is native-only; skip all of it on web (would throw).
    if (Platform.OS === 'web') return;
    if (!ready) return;
    // Cold start: consume the tap that launched the app, then clear it so it
    // can't be replayed on a subsequent ordinary launch.
    const launchResponse = Notifications.getLastNotificationResponse();
    if (launchResponse) {
      handleResponse(launchResponse);
      Notifications.clearLastNotificationResponse();
    }
    // Foreground / background: taps while the app is already running.
    const sub = Notifications.addNotificationResponseReceivedListener(handleResponse);
    return () => sub.remove();
  }, [ready, handleResponse]);
}
