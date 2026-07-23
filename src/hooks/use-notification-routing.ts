import * as Notifications from 'expo-notifications';
import { type Href, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { routeForNotificationResponse } from '@/lib/notification-routing';

/**
 * Route to the right tab when the user taps a notification. Tapping a reach-out
 * nudge opens the Today tab (the app otherwise opens to Circles by default).
 *
 * Uses `addNotificationResponseReceivedListener`, which fires for taps while the
 * app is running/backgrounded AND for the tap that cold-launched the app —
 * without replaying a stale past response on an ordinary launch (so it never
 * fights the default Circles landing). Gated on `ready` so navigation only runs
 * once the router/database are up.
 *
 * No-op on web: `expo-notifications` has no web implementation, so calling any of
 * its methods throws in the web/desktop (Electron) bundle. Notifications aren't a
 * web feature, so the effect early returns before touching the module on web.
 */
export function useNotificationRouting(ready: boolean): void {
  const router = useRouter();

  useEffect(() => {
    // expo-notifications is native-only; skip all of it on web (would throw).
    if (Platform.OS === 'web') return;
    if (!ready) return;
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const route = routeForNotificationResponse(response);
      // The route is a validated in-app path (a tab route or `/person/<id>`),
      // built dynamically, so cast to the typed-routes `Href` for navigation.
      if (route) router.navigate(route as Href);
    });
    return () => sub.remove();
  }, [ready, router]);
}
