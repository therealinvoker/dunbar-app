import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { InputDialog } from '@/components/InputDialog';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { setSetting } from '@/data/repository';
import type { InfoField } from '@/data/types';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import {
  ASSISTANT_INTRO_BODY,
  ASSISTANT_INTRO_FLAG_KEY,
  ASSISTANT_INTRO_TITLE,
  shouldShowAssistantIntro,
} from '@/lib/assistant-intro';

/** Options for opening the Assistant from any entry point. */
export type StartAssistantOptions = {
  /** Single-contact mode: the candidate pool is exactly this person. */
  personId?: string;
  /** Pre-selected fields for a focused request (e.g. `['birthday']`). */
  presetFields?: InfoField[];
  /**
   * Whether the `presetFields` LOCK the picker to exactly those fields (a
   * read-only "Requesting" summary) versus merely pre-selecting them in the
   * full, editable picker. Only meaningful alongside `presetFields`. Defaults
   * to false — seed-but-editable — so e.g. the Insights ▸ Birthdays entry
   * pre-checks birthday yet still lets the user add address/email/phone, while
   * the Add-phone/email prompt passes `true` to lock to the one missing field.
   */
  lockFields?: boolean;
  /**
   * Skip the first-run intro sheet (still records it as seen). Used by the
   * Today card, which already shows the explanation as its own body.
   */
  skipIntro?: boolean;
};

/** What the Assistant will open with once intro + name gating clears. */
type Target = { personId?: string; presetFields?: InfoField[]; lockFields?: boolean };

/** Which gating step is currently on screen (idle = nothing showing). */
type Phase = 'idle' | 'intro' | 'name';

/**
 * The shared Assistant launcher used by every info-request entry point (person
 * detail, Today card, Insights birthdays, the Add phone/email prompt). It
 * centralises the two pre-flight gates so no surface duplicates them:
 *
 *  1. First run only — show the one-time explanation sheet (reusing the shared
 *     `assistant-intro` copy + settings flag).
 *  2. Always — if the user's display name is unset, capture it via the same
 *     `InputDialog` + `useUserDisplayName` wiring Settings uses, and only then
 *     open `/request-info` with the appropriate params.
 *
 * Returns `startAssistant(opts)` to kick the flow off and a `dialog` element to
 * render once from the host (mirrors `useReachOut`'s `dialog`), so the gating
 * modals live wherever the hook is used.
 */
export function useAssistant(): {
  startAssistant: (opts?: StartAssistantOptions) => void;
  dialog: React.ReactElement;
} {
  const router = useRouter();
  const styles = useThemedStyles(makeStyles);
  const { name, setName } = useUserDisplayName();
  const introFlag = useSetting(ASSISTANT_INTRO_FLAG_KEY);

  const [phase, setPhase] = useState<Phase>('idle');
  const [target, setTarget] = useState<Target>({});

  const markIntroSeen = () => {
    if (shouldShowAssistantIntro(introFlag)) void setSetting(ASSISTANT_INTRO_FLAG_KEY, '1');
  };

  const openRequestInfo = (t: Target) => {
    const params: Record<string, string> = {};
    if (t.personId) params.personId = t.personId;
    if (t.presetFields && t.presetFields.length > 0) {
      params.presetFields = t.presetFields.join(',');
      // Only carry the lock flag when there's something to lock; a bare
      // `lockFields` with no presets would have nothing to fix the picker to.
      if (t.lockFields) params.lockFields = '1';
    }
    router.push({ pathname: '/request-info', params });
  };

  // After the intro clears (or when it's skipped), require a name before we open
  // the Assistant: an unset name opens the capture dialog; otherwise go straight.
  const proceedAfterIntro = (t: Target) => {
    if (name.trim().length === 0) {
      setTarget(t);
      setPhase('name');
      return;
    }
    setPhase('idle');
    openRequestInfo(t);
  };

  const startAssistant = (opts: StartAssistantOptions = {}) => {
    const t: Target = {
      personId: opts.personId,
      presetFields: opts.presetFields,
      lockFields: opts.lockFields,
    };
    if (!opts.skipIntro && shouldShowAssistantIntro(introFlag)) {
      setTarget(t);
      setPhase('intro');
      return;
    }
    // The Today card path already showed the explanation, so mark it seen here
    // too — every surface converges on the same "seen once" state.
    markIntroSeen();
    proceedAfterIntro(t);
  };

  const continueFromIntro = () => {
    markIntroSeen();
    proceedAfterIntro(target);
  };

  const submitName = (value: string) => {
    const trimmed = value.trim();
    setPhase('idle');
    if (!trimmed) return;
    setName(trimmed);
    openRequestInfo(target);
  };

  // Shared intro card content — identical on native and web.
  const introBody = (
    <Card style={styles.card}>
      <Eyebrow>Information assistant</Eyebrow>
      <Title style={styles.title}>{ASSISTANT_INTRO_TITLE}</Title>
      <Muted style={styles.body}>{ASSISTANT_INTRO_BODY}</Muted>
      <Pressable
        onPress={continueFromIntro}
        accessibilityRole="button"
        accessibilityLabel="Continue to the assistant"
        style={styles.cta}>
        <Body style={styles.ctaText}>Continue</Body>
      </Pressable>
      <Pressable
        onPress={() => setPhase('idle')}
        accessibilityRole="button"
        accessibilityLabel="Not now"
        style={styles.dismiss}>
        <Body style={styles.dismissText}>Not now</Body>
      </Pressable>
    </Card>
  );

  const dialog = (
    <>
      {/* Desktop web: a centered themed dialog instead of a native Modal. The
          name-capture step below (InputDialog) is a separate phase, so the two
          never stack. */}
      {Platform.OS === 'web' ? (
        <Dialog
          visible={phase === 'intro'}
          onClose={() => setPhase('idle')}
          label={ASSISTANT_INTRO_TITLE}>
          {introBody}
        </Dialog>
      ) : (
        <Modal
          visible={phase === 'intro'}
          transparent
          animationType="fade"
          onRequestClose={() => setPhase('idle')}>
          <View style={styles.backdrop}>{introBody}</View>
        </Modal>
      )}
      <InputDialog
        visible={phase === 'name'}
        title="Your name"
        message="This is how Dunbar signs the messages it sends your friends on your behalf."
        placeholder="e.g. Alex Rivera"
        submitLabel="Save"
        autoCapitalize="words"
        onCancel={() => setPhase('idle')}
        onSubmit={submitName}
      />
    </>
  );

  return { startAssistant, dialog };
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.xl,
      backgroundColor: 'rgba(0,0,0,0.35)',
    },
    card: {
      alignSelf: 'stretch',
      gap: Spacing.sm,
      paddingVertical: Spacing.xl,
    },
    title: {
      fontSize: 18,
      marginTop: 2,
    },
    body: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    cta: {
      alignItems: 'center',
      marginTop: Spacing.md,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    ctaText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    dismiss: {
      alignItems: 'center',
      paddingVertical: 8,
    },
    dismissText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
  });
