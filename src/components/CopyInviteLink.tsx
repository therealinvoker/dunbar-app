import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useThemedStyles } from '@/hooks/use-theme';
import { getOrCreateAnonId } from '@/lib/analytics';
import { buildInviteUrl } from '@/lib/invite';

/**
 * Prominent "Copy invite link" action for the top of the Settings → Invite
 * section. Copies the app's referral-tagged invite URL (the same source of truth
 * the Text/Email invite flows use — {@link buildInviteUrl} keyed by the device's
 * anonymous id) to the clipboard and raises the app-wide success toast.
 *
 * OTA-safe: `expo-clipboard` is already part of the shipped native build, so this
 * needs no new native module.
 */
export function CopyInviteLink() {
  const styles = useThemedStyles(makeStyles);
  // Guards against a double-tap firing two copies/toasts while the ref resolves.
  const [copying, setCopying] = useState(false);

  const copyLink = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const ref = await getOrCreateAnonId();
      const link = buildInviteUrl(ref);
      await Clipboard.setStringAsync(link);
      showSuccessToast('Invite link copied');
    } finally {
      setCopying(false);
    }
  };

  return (
    <Pressable
      onPress={copyLink}
      accessibilityRole="button"
      accessibilityLabel="Copy invite link"
      style={styles.card}>
      <View style={styles.icon}>
        <Body style={styles.iconGlyph}>⧉</Body>
      </View>
      <View style={styles.text}>
        <Title style={styles.title}>Copy invite link</Title>
        <Muted style={styles.sub}>Paste it anywhere to share Dunbar</Muted>
      </View>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      padding: 16,
      marginTop: Spacing.lg,
      borderRadius: Radius.xl,
      backgroundColor: c.accent,
    },
    icon: {
      width: 44,
      height: 44,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.white,
    },
    iconGlyph: {
      color: c.accent,
      fontSize: 22,
      lineHeight: 26,
      fontWeight: '600',
    },
    text: {
      flex: 1,
      gap: 3,
    },
    title: {
      fontSize: 16,
      color: c.white,
    },
    sub: {
      fontSize: 12.5,
      color: c.white,
      opacity: 0.85,
    },
  });
