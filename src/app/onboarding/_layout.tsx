import { Stack } from 'expo-router';

import { useColors } from '@/hooks/use-theme';

// Connection detail screens reachable from Connect/Settings are presented as
// dismissible bottom-sheet modals (swipe-down + Close), matching the app's
// root-level modal pattern, so tapping e.g. Settings → Instagram can always be
// closed. The onboarding flow screens (welcome, connect) keep the push.
const SHEET_MODAL = { presentation: 'modal', animation: 'slide_from_bottom' } as const;

export default function OnboardingLayout() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
        animation: 'slide_from_right',
      }}>
      <Stack.Screen name="meta-helper" options={SHEET_MODAL} />
      <Stack.Screen name="whatsapp-helper" options={SHEET_MODAL} />
      <Stack.Screen name="interest" options={SHEET_MODAL} />
      <Stack.Screen name="messages-helper" options={SHEET_MODAL} />
    </Stack>
  );
}
