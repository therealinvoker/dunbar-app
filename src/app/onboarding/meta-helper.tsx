import { useLocalSearchParams, useRouter } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { startMetaImport, type MetaTarget } from '@/lib/meta-import';

const COPY: Record<MetaTarget, { app: string; headline: string; em: string; extra: string }> = {
  instagram: {
    app: 'Instagram',
    headline: 'Add the people you',
    em: 'message on Instagram.',
    extra: '',
  },
  facebook: {
    app: 'Facebook',
    headline: 'Add your Messenger chats and',
    em: 'Facebook friends.',
    extra: ' and Friends',
  },
};

export default function MetaHelper() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { target: raw } = useLocalSearchParams<{ target?: string }>();
  const target: MetaTarget = raw === 'facebook' ? 'facebook' : 'instagram';
  const copy = COPY[target];

  const steps = [
    `In ${copy.app}, go to Settings → Accounts Center → Your information and permissions → Download your information.`,
    `Choose the JSON format (not HTML) and set the date range to “All time”, then select Messages${copy.extra}. All time gives Dunbar your full history and accurate last-contact dates.`,
    "Meta emails you when the file is ready — usually minutes, sometimes a day or two.",
    'Save the .zip to Files, then come back and pick it below.',
  ];

  const pickFile = () => {
    startMetaImport(target);
    router.back();
  };

  const content = (
    <Screen contentStyle={styles.content}>
      <SheetHeader onClose={() => router.back()} />
      <View style={styles.top}>
        <Eyebrow>Messaging and Social</Eyebrow>
        <Display style={styles.headline}>
          {copy.headline} <DisplayEm>{copy.em}</DisplayEm>
        </Display>
        <Body>
          {copy.app} lets you export your own data. We read how often you message each person —
          frequency and last contact only, never the message text — right here on your phone.
        </Body>

        <View style={styles.steps}>
          {steps.map((step, i) => (
            <View key={step} style={styles.step}>
              <View style={styles.stepNum}>
                <Body style={styles.stepNumText}>{i + 1}</Body>
              </View>
              <View style={styles.stepBody}>
                <Body>{step}</Body>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.note}>
          <Muted style={styles.noteText}>
            Your archive is unzipped and read on this device — nothing is uploaded. Meta&apos;s export
            gives names without a phone or email, so we match people to your contacts; add a number
            later if you want to reach out. Group chats are left out.
          </Muted>
        </View>
      </View>

      <Button label="Choose your file" onPress={pickFile} />
    </Screen>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `onboarding/_layout`); native keeps the bottom-sheet
  // content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={() => router.back()} fullHeight label={`Import from ${copy.app}`}>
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
    note: {
      backgroundColor: c.surfaceAlt,
      borderRadius: Radius.lg,
      padding: 13,
      marginTop: Spacing.xs,
    },
    noteText: {
      fontSize: 12.5,
      lineHeight: 18,
    },
  });
