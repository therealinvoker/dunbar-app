import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

// TODO: Publish the helper to npm as `dunbar-app` so this command works for
// external users. Until then it only runs from a local checkout.
const HELPER_COMMAND = 'npx dunbar-app';

const STEPS = [
  'On your Mac, open Terminal and run:',
  'We find and rank the friends you message most frequently.',
  'Scan that QR with this iPhone (both devices on the same Wi-Fi) to import automatically. No AirDrop, no files.',
];

export default function MessagesHelper() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const [copied, setCopied] = useState(false);

  const copyCommand = async () => {
    await Clipboard.setStringAsync(HELPER_COMMAND);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const content = (
    <Screen contentStyle={styles.content}>
      <SheetHeader onClose={() => router.back()} />
      <View style={styles.top}>
        <Eyebrow>Messaging and Social</Eyebrow>
        <Display style={styles.headline}>
          Add Messages from your <DisplayEm>Mac.</DisplayEm>
        </Display>
        <Body>
          A tiny Mac helper reads your Messages history locally and hands it straight to this iPhone
          over your Wi-Fi — frequency and last-contacted only, never the message text.
        </Body>

        <View style={styles.steps}>
          {STEPS.map((step, i) => (
            <View key={step} style={styles.step}>
              <View style={styles.stepNum}>
                <Body style={styles.stepNumText}>{i + 1}</Body>
              </View>
              <View style={styles.stepBody}>
                <Body>{step}</Body>
                {i === 0 ? (
                  <View style={styles.codeBlock}>
                    <Text selectable style={styles.codeText}>
                      {HELPER_COMMAND}
                    </Text>
                    <Pressable
                      onPress={copyCommand}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={copied ? 'Command copied' : 'Copy command'}
                      style={styles.copyButton}>
                      <SymbolView
                        name={copied ? 'checkmark' : 'doc.on.doc'}
                        size={18}
                        tintColor={copied ? c.sage : c.muted}
                      />
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </View>
          ))}
        </View>

        <Muted style={styles.note}>
          Prefer to do it by hand? Spreadsheet import still works as a manual fallback — export a CSV
          and use Connect → Spreadsheet.
        </Muted>
      </View>

      <Button label="Got it" onPress={() => router.back()} />
    </Screen>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `onboarding/_layout`); native keeps the bottom-sheet
  // content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={() => router.back()} fullHeight label="Add Messages from your Mac">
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
      paddingBottom: Spacing.xl,
    },
    top: {
      gap: Spacing.md,
    },
    headline: {
      marginTop: Spacing.xs,
    },
    steps: {
      gap: Spacing.lg,
      marginTop: Spacing.md,
      paddingVertical: Spacing.sm,
    },
    step: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 12,
    },
    stepNum: {
      width: 26,
      height: 26,
      borderRadius: Radius.pill,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepNumText: {
      color: c.white,
      fontWeight: '700',
      fontSize: 13,
    },
    stepBody: {
      flex: 1,
      gap: 8,
    },
    codeBlock: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      backgroundColor: c.surfaceAlt,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.lg,
      marginTop: 2,
    },
    codeText: {
      flex: 1,
      fontFamily: 'Courier',
      fontSize: 15,
      color: c.ink,
    },
    copyButton: {
      padding: 2,
    },
    note: {
      fontSize: 12.5,
      lineHeight: 18,
    },
  });
