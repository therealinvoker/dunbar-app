import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { getUserDisplayName } from '@/hooks/use-user-display-name';
import { getUserProfile } from '@/hooks/use-user-profile';
import {
  resetWhatsAppImport,
  startWhatsAppImport,
  useWhatsAppImport,
  type WhatsAppSender,
} from '@/lib/whatsapp-import';

const STEPS = [
  'In WhatsApp, open the chat with the person you want to add.',
  'Tap their name at the top, then scroll down and tap Export Chat.',
  'Choose Without Media, then Save to Files.',
  'Come back here and pick that .zip below.',
];

/** A candidate sender's readable label — a saved name or a bare number. */
const senderLabel = (s: WhatsAppSender): string => s.raw;

export default function WhatsAppHelper() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const imp = useWhatsAppImport();

  // The self-chooser is screen-local: `startWhatsAppImport` calls `chooseSelf`
  // when a 2-person chat is ambiguous, and we resolve that promise once the user
  // taps a candidate (or closes the sheet). Keeps the parser pure.
  const [candidates, setCandidates] = useState<WhatsAppSender[]>([]);
  const resolverRef = useRef<((s: WhatsAppSender | null) => void) | null>(null);

  const chooseSelf = (cands: WhatsAppSender[]) =>
    new Promise<WhatsAppSender | null>((resolve) => {
      resolverRef.current = resolve;
      setCandidates(cands);
    });

  const resolveSelf = (sender: WhatsAppSender | null) => {
    setCandidates([]);
    resolverRef.current?.(sender);
    resolverRef.current = null;
  };

  const pickFile = () => {
    resetWhatsAppImport();
    const profile = getUserProfile();
    startWhatsAppImport({
      selfHints: { name: getUserDisplayName(), phone: profile.phone },
      chooseSelf,
    });
  };

  const close = () => {
    resolveSelf(null);
    router.back();
  };

  const isRunning = imp.status === 'running';
  const isChoosing = candidates.length > 0;
  const total = imp.imported + imp.updated;
  const resultMessage =
    imp.status === 'done'
      ? total > 0
        ? `Sorted ${total} ${total === 1 ? 'person' : 'people'} from that chat`
        : 'No new people in that chat'
      : imp.status === 'error'
        ? imp.error
        : undefined;

  const content = (
    <Screen contentStyle={styles.content}>
      <SheetHeader onClose={close} />
      <View style={styles.top}>
        <Eyebrow>Messaging and Social</Eyebrow>
        <Display style={styles.headline}>
          Add the people you <DisplayEm>WhatsApp.</DisplayEm>
        </Display>
        <Body>
          WhatsApp lets you export one chat at a time. We read how often you message that person —
          frequency and last contact only, never the message text — right here on your phone.
        </Body>

        <View style={styles.steps}>
          {STEPS.map((step, i) => (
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
            WhatsApp has no bulk export — each export is a single conversation, so add your closest
            chats one at a time. Your export is unzipped and read on this device; nothing is uploaded.
            Group chats are left out.
          </Muted>
        </View>

        {isChoosing ? (
          <View style={styles.chooser}>
            <Title style={styles.chooserTitle}>Which of these is you?</Title>
            <Muted style={styles.noteText}>
              We couldn&apos;t tell which sender is you, so we won&apos;t import you by mistake.
            </Muted>
            {candidates.map((cand) => (
              <Pressable
                key={cand.raw}
                onPress={() => resolveSelf(cand)}
                accessibilityRole="button"
                style={styles.candidate}>
                <Body style={styles.candidateText}>{senderLabel(cand)}</Body>
              </Pressable>
            ))}
          </View>
        ) : null}

        {isRunning && !isChoosing ? (
          <View style={styles.status}>
            <ActivityIndicator size="small" color={c.muted} />
            <Muted style={styles.noteText}>Reading that chat… {Math.round(imp.fraction * 100)}%</Muted>
          </View>
        ) : null}

        {resultMessage ? (
          <View style={styles.status}>
            <Muted style={styles.noteText}>{resultMessage}</Muted>
          </View>
        ) : null}
      </View>

      <Button
        label={imp.status === 'done' ? 'Import another chat' : 'Choose your file'}
        onPress={pickFile}
        disabled={isRunning}
      />
    </Screen>
  );

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `onboarding/_layout`); native keeps the bottom-sheet
  // content.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={close} fullHeight label="Import from WhatsApp">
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
    chooser: {
      gap: Spacing.sm,
      marginTop: Spacing.xs,
    },
    chooserTitle: {
      fontSize: 15,
    },
    candidate: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingVertical: 13,
      paddingHorizontal: 14,
    },
    candidateText: {
      color: c.ink,
      fontWeight: '600',
    },
    status: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginTop: Spacing.xs,
    },
  });
