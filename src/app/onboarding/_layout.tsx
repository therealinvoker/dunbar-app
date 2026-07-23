import { Stack } from 'expo-router';
import { Platform } from 'react-native';

import { useColors } from '@/hooks/use-theme';

export default function OnboardingLayout() {
  const colors = useColors();
  // Connection detail screens reachable from Connect/Settings are presented as
  // dismissible bottom-sheet modals (swipe-down + Close), matching the app's
  // root-level modal pattern, so tapping e.g. Settings → Instagram can always be
  // closed. The onboarding flow screens (welcome, connect) keep the push.
  //
  // Desktop web: these helper routes each render their content inside a centered
  // `<Dialog>` (see each screen's `Platform.OS === 'web'` branch), so — exactly
  // like the root `_layout` overlay routes — we present them as a transparent,
  // non-animated modal on web, letting the Dialog's own scrim keep the view
  // behind it visible. All four share these options so they flip together (a
  // partial swap would leave an unwrapped transparent screen). Native keeps the
  // bottom-sheet `slide_from_bottom` modal exactly as before.
  const isWeb = Platform.OS === 'web';
  const sheetModalOptions = {
    presentation: (isWeb ? 'transparentModal' : 'modal') as 'transparentModal' | 'modal',
    animation: (isWeb ? 'none' : 'slide_from_bottom') as 'none' | 'slide_from_bottom',
    ...(isWeb ? { contentStyle: { backgroundColor: 'transparent' } } : null),
  };
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
        animation: 'slide_from_right',
      }}>
      <Stack.Screen name="meta-helper" options={sheetModalOptions} />
      <Stack.Screen name="whatsapp-helper" options={sheetModalOptions} />
      <Stack.Screen name="interest" options={sheetModalOptions} />
      <Stack.Screen name="messages-helper" options={sheetModalOptions} />
    </Stack>
  );
}
