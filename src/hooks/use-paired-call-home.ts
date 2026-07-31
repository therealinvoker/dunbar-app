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

  useEffect(() => {
    if (!ready || Platform.OS === 'web') return;

    const navigateToReview = (coords: ReviewCoords) => {
      router.push({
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
    callHome();
    const sub = AppState.addEventListener('change', (next) => {
      const cameToForeground = appState.current.match(/inactive|background/) && next === 'active';
      appState.current = next;
      if (cameToForeground) callHome();
    });
    return () => sub.remove();
  }, [ready, router]);
}
