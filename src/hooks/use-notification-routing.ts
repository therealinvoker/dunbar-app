import * as Notifications from 'expo-notifications';
import { type Href, useRouter } from 'expo-router';
import { useEffect } from 'react';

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
 */
export function useNotificationRouting(ready: boolean): void {
  const router = useRouter();

  useEffect(() => {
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
