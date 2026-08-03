import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Body, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { CAL_CONNECTED_SETTING_KEY } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { parseCalendarAccounts } from '@/lib/calendar-accounts';
import {
  CAL_GOOGLE_REAUTH_SETTING_KEY,
  parseCalendarReauthEmails,
} from '@/lib/calendar-google-sync';
import { withAlpha } from '@/lib/circles';

/**
 * Attention banner shown when a connected Google Calendar account's refresh token
 * was rejected (`invalid_grant`) and auto-sync can no longer pull its events. The
 * background sync flags the account under `CAL_GOOGLE_REAUTH_SETTING_KEY`; this
 * reads that flag reactively and, when it intersects a STILL-connected account
 * (so a since-disconnected account's stale flag never lingers), invites the user
 * to reconnect. Renders nothing when no connected account needs re-auth.
 *
 * The Reconnect action routes to the Connections hub (`connect-sources`), where
 * the real OAuth flow (offline access + consent) lives and clears the flag on
 * success — this component never re-implements OAuth. It is the primary recovery
 * path on desktop, where the browser flow may never issue a refresh token.
 */
export function CalendarReauthBanner() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();

  const reauthEmails = parseCalendarReauthEmails(useSetting(CAL_GOOGLE_REAUTH_SETTING_KEY));
  const connectedEmails = parseCalendarAccounts(useSetting(CAL_CONNECTED_SETTING_KEY))
    .map((a) => a.email)
    .filter(Boolean);
  const needing = reauthEmails.filter((email) => connectedEmails.includes(email));

  if (needing.length === 0) return null;

  const message =
    needing.length === 1
      ? `Reconnect ${needing[0]} to keep your calendar up to date.`
      : `Reconnect ${needing.length} calendar accounts to keep your calendar up to date.`;

  const openReconnect = (): void => {
    router.push({ pathname: '/onboarding/connect-sources', params: { entry: 'settings' } });
  };

  return (
    <View style={styles.banner} accessibilityRole="alert">
      <View style={styles.text}>
        <Title style={styles.title}>Calendar needs reconnecting</Title>
        <Body style={styles.message}>{message}</Body>
      </View>
      <Pressable
        onPress={openReconnect}
        accessibilityRole="button"
        accessibilityLabel="Reconnect Google Calendar"
        style={[styles.action, { borderColor: c.amber }]}>
        <Body style={[styles.actionText, { color: c.amber }]}>Reconnect</Body>
      </Pressable>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      marginTop: Spacing.sm,
      marginBottom: Spacing.sm,
      paddingVertical: 12,
      paddingHorizontal: 14,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.amber,
      backgroundColor: withAlpha(c.amber, 0.12),
    },
    text: {
      flex: 1,
      gap: 2,
    },
    title: {
      fontSize: 14,
      color: c.ink,
    },
    message: {
      fontSize: 12.5,
      lineHeight: 17,
      color: c.inkSecondary,
    },
    action: {
      flexShrink: 0,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: Radius.pill,
      borderWidth: 1,
      backgroundColor: 'transparent',
    },
    actionText: {
      fontSize: 12.5,
      fontWeight: '600',
    },
  });
