import { useLocalSearchParams, useRouter } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import type { InterestSource } from '@/lib/interest';

const LABELS: Record<InterestSource, string> = {
  instagram: 'Instagram',
  microsoft: 'Microsoft 365 / Outlook',
  x: 'X',
  messenger: 'Messenger',
  whatsapp: 'WhatsApp',
};

export default function Interest() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { source } = useLocalSearchParams<{ source?: InterestSource }>();
  const name = source && source in LABELS ? LABELS[source] : 'that';

  const content = (
    <Screen scroll={false} contentStyle={styles.content}>
      <SheetHeader onClose={() => router.back()} />
      <View style={styles.top}>
        <Animated.View entering={ZoomIn.duration(420)} style={styles.check}>
          <Display style={styles.checkMark}>✓</Display>
        </Animated.View>
        <Animated.View entering={FadeInDown.delay(180).duration(500)} style={styles.copy}>
          <Eyebrow>You&apos;re on the list</Eyebrow>
          <Display style={styles.headline}>
            Thanks for your <DisplayEm>interest.</DisplayEm>
          </Display>
          <Body style={styles.body}>
            {name} sync isn&apos;t ready yet — but noting your interest helps us decide what to build
            next. We&apos;ll let you know the moment it&apos;s available.
          </Body>
        </Animated.View>
      </View>

      <Button label="Back to sources" variant="outline" onPress={() => router.back()} />
    </Screen>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `onboarding/_layout`); native keeps the bottom-sheet
  // content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={() => router.back()} fullHeight label="Thanks for your interest">
        {content}
      </Dialog>
    );
  }

  return content;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xxl,
    },
    top: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.xl,
    },
    check: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: c.sage,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkMark: {
      color: c.white,
      fontSize: 38,
      lineHeight: 44,
    },
    copy: {
      alignItems: 'center',
      gap: Spacing.sm,
    },
    headline: {
      textAlign: 'center',
      fontSize: 32,
      lineHeight: 38,
    },
    body: {
      textAlign: 'center',
      paddingHorizontal: Spacing.md,
    },
  });
