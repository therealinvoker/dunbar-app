import { Redirect } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { hasDatabase } from '@/data/db';
import { setSetting } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';

/**
 * Send returning users straight to Circles; first-timers start onboarding.
 *
 * DESKTOP (Electron web shell): the mobile first-run explainers (welcome → tips →
 * connect) are a PHONE flow. On desktop, onboarding IS the Connect & Sync overlay
 * plus the empty Circles board's sample demo and its "Next, add your contacts."
 * CTA — so a desktop user always lands on Circles as a completed user. We persist
 * the SAME `onboarding_complete` flag the normal completion (`finishOnboarding` in
 * onboarding/connect.tsx) writes, so the returning-user state survives the Electron
 * post-import app-view reload (`reloadAppView` reboots the guest at "/", which would
 * otherwise bounce a not-yet-completed user back into the explainers). Native mobile
 * keeps its first-run explainers unchanged.
 */
export default function Index() {
  const onboardingComplete = useSetting('onboarding_complete');
  const isDesktop = Platform.OS === 'web';

  // Desktop only: durably mark onboarding complete (once, idempotent) so every
  // subsequent app-view reload treats the user as returning — mirrors the flag the
  // normal `finishOnboarding` completion sets. No-op on native.
  useEffect(() => {
    if (isDesktop && onboardingComplete !== undefined && onboardingComplete !== '1') {
      void setSetting('onboarding_complete', '1');
    }
  }, [isDesktop, onboardingComplete]);

  // Desktop skips the mobile explainers entirely and goes straight to Circles.
  if (isDesktop) return <Redirect href="/(tabs)/circles" />;

  if (hasDatabase && onboardingComplete === undefined) return null;

  return (
    <Redirect href={onboardingComplete === '1' ? '/(tabs)/circles' : '/onboarding/welcome'} />
  );
}
