import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, InteractionManager, Platform } from 'react-native';

import { runPairedCallHome, type ReviewCoords } from '@/lib/paired-callhome';

/**
 * Wire the phone's "call home on open" (mechanism B): whenever the app becomes active — the one
 * reliable iOS trigger — and a paired desktop is remembered, pull the desktop's snapshot and either
 * silently apply the union or route the user to the existing review surface. Mounted once at the app
 * root (see `app/_layout.tsx`).
 *
 * Native-only: the closed-loop converge needs the LAN server, and the whole feature is phone→desktop.
 * On web/desktop (the Electron shell) this hook is inert. Gated on `ready` so the router is mounted
 * before any navigation to `/import`.
 */
export function usePairedCallHome(ready: boolean): void {
  const router = useRouter();
  const appState = useRef(AppState.currentState);

  // Keep the LATEST router in a ref so the AppState listener can navigate to review without the effect
  // depending on `router`. `useRouter()` returns a NEW object reference on every navigation, so keeping
  // it in the dep array tore the effect down and re-ran `callHome()` on every route change — the phone
  // appeared to "constantly sync" during normal navigation. Syncing the ref in its own commit-time effect
  // (never during render) means navigation refreshes the ref but never re-subscribes the listener, so the
  // sync only fires on mount + real background → active transitions.
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  useEffect(() => {
    if (!ready || Platform.OS === 'web') return;

    const navigateToReview = (coords: ReviewCoords) => {
      // Read the latest router off the ref so review-mode navigation keeps working after route changes.
      routerRef.current.push({
        pathname: '/import',
        params: {
          host: String(coords.host),
          port: String(coords.port),
          token: String(coords.token),
          mode: 'syncdevices',
        },
      });
    };

    const callHome = () => {
      // Defer off the first paint so a foreground never blocks launch/UI; the orchestration guards
      // its own re-entry (the echo/loop flag), so overlapping foregrounds collapse to one pass.
      InteractionManager.runAfterInteractions(() => {
        void runPairedCallHome({ navigateToReview });
      });
    };

    // Run once on mount (the app is already active), then on every background → active transition.
    // Deps are `[ready]` only: navigation must NEVER re-subscribe this listener or re-fire a sync.
    callHome();
    const sub = AppState.addEventListener('change', (next) => {
      const cameToForeground = appState.current.match(/inactive|background/) && next === 'active';
      appState.current = next;
      if (cameToForeground) callHome();
    });
    return () => sub.remove();
  }, [ready]);
}
