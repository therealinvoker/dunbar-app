import { Redirect } from 'expo-router';

import { hasDatabase } from '@/data/db';
import { useSetting } from '@/hooks/use-dunbar-data';

/** Send returning users straight to Circles; first-timers start onboarding. */
export default function Index() {
  const onboardingComplete = useSetting('onboarding_complete');

  if (hasDatabase && onboardingComplete === undefined) return null;

  return (
    <Redirect href={onboardingComplete === '1' ? '/(tabs)/circles' : '/onboarding/welcome'} />
  );
}
