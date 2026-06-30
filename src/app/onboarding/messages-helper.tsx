import { useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

// TODO: Publish the helper to npm as `dunbar-messages-helper` so this command
// works for external users. Until then it only runs from a local checkout.
const HELPER_COMMAND = 'npx dunbar-messages-helper';

const STEPS = [
  'On your Mac, open Terminal and run the command below. (Terminal needs Full Disk Access — enable it in System Settings → Privacy & Security → Full Disk Access, the same as the README.)',
  'It reads your Messages history locally — frequency and last-contacted only, never the message text — then prints a QR code.',
  'Scan that QR with this iPhone (both devices on the same Wi-Fi) to import automatically. No AirDrop, no files.',
];

export default function MessagesHelper() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();

  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Eyebrow>Messaging and Social</Eyebrow>
        <Display style={styles.headline}>
          Add Messages from your <DisplayEm>Mac.</DisplayEm>
        </Display>
        <Body>
          iOS sandboxing means Dunbar can't read iMessage directly. Instead, a tiny Mac helper reads
          your Messages history locally and hands it straight to this iPhone over your Wi-Fi —
          frequency and last-contacted only, never the message text.
        </Body>

        <View style={styles.steps}>
          {STEPS.map((step, i) => (
            <View key={step} style={styles.step}>
              <View style={styles.stepNum}>
                <Body style={styles.stepNumText}>{i + 1}</Body>
              </View>
              <Body style={styles.stepText}>{step}</Body>
            </View>
          ))}
        </View>

        <View style={styles.codeBlock}>
          {/* No clipboard module is installed in this project, so the command is
              long-press selectable rather than copied by a button. */}
          <Text selectable style={styles.codeText}>
            {HELPER_COMMAND}
          </Text>
        </View>
        <Muted style={styles.note}>Long-press the command to copy it.</Muted>

        <Muted style={styles.note}>
          Prefer to do it by hand? Spreadsheet import still works as a manual fallback — export a CSV
          and use Connect → Spreadsheet.
        </Muted>
      </View>

      <Button label="Got it" onPress={() => router.back()} />
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      paddingVertical: Spacing.xl,
    },
    top: {
      gap: Spacing.md,
    },
    headline: {
      marginTop: Spacing.xs,
    },
    steps: {
      gap: Spacing.sm,
      marginTop: Spacing.sm,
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
    stepText: {
      flex: 1,
    },
    codeBlock: {
      backgroundColor: c.surfaceAlt,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.lg,
      marginTop: Spacing.xs,
    },
    codeText: {
      fontFamily: 'Courier',
      fontSize: 15,
      color: c.ink,
    },
    note: {
      fontSize: 12.5,
      lineHeight: 18,
    },
  });
