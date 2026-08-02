import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Dialog } from '@/components/Dialog';
import { InfoRequestExplainer } from '@/components/InfoRequestExplainer';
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
import {
  getRequestCapabilities,
  type InfoRequestChoice,
  isTextBackExplainerDismissed,
  rememberedInfoRequestChoice,
  type RequestCapabilities,
  TEXT_BACK_EXPLAINER_DISMISSED_KEY,
} from '@/lib/assistant-capabilities';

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
  /**
   * The `presetFields` were derived from the fields we're MISSING for this
   * friend (drives the composer's "We're missing…" eyebrow). Purely cosmetic.
   */
  seededFromMissing?: boolean;
  /**
   * Offer the link-vs-text-back choice (the friend-detail "Request updated
   * information" entry). On the desktop shell this shows the two-choice explainer
   * (until the user picks "Don't ask again"); on mobile / plain browser there is
   * no text-back path, so it's ignored and the flow proceeds straight to the
   * link composer. Other entry points (Today, Insights) omit it.
   */
  offerTextBack?: boolean;
};

/** What the Assistant will open with once intro + name gating clears. */
type Target = {
  personId?: string;
  presetFields?: InfoField[];
  lockFields?: boolean;
  seededFromMissing?: boolean;
  /** Compose with the text-back message variant (the friend can reply by text). */
  textBack?: boolean;
};

/** Which gating step is currently on screen (idle = nothing showing). */
type Phase = 'idle' | 'explain' | 'intro' | 'name';

/**
 * The shared Assistant launcher used by every info-request entry point (person
 * detail, Today card, Insights birthdays, the Add phone/email prompt). It
 * centralises the pre-flight gates so no surface duplicates them:
 *
 *  0. Person-detail entry only (`offerTextBack`) — on the desktop shell, show the
 *     one-time link-vs-text-back explainer so the user can pick how the friend
 *     replies. Suppressed after "Don't ask again"; never shown off-desktop.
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
  const explainerFlag = useSetting(TEXT_BACK_EXPLAINER_DISMISSED_KEY);

  const [phase, setPhase] = useState<Phase>('idle');
  const [target, setTarget] = useState<Target>({});
  // Capabilities resolved (async) when the explainer is about to show, so the
  // sheet can enable/disable the text-back option based on FDA + on-device LLM.
  const [capabilities, setCapabilities] = useState<RequestCapabilities | null>(null);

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
    if (t.textBack) params.textBack = '1';
    if (t.seededFromMissing) params.seededMissing = '1';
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

  // The first-run intro gate → then the name gate → then the composer. Shared by
  // the direct entry points and the two explainer choices.
  const enterIntroGate = (t: Target, skipIntro: boolean) => {
    if (!skipIntro && shouldShowAssistantIntro(introFlag)) {
      setTarget(t);
      setPhase('intro');
      return;
    }
    // The Today card path already showed the explanation, so mark it seen here
    // too — every surface converges on the same "seen once" state.
    markIntroSeen();
    proceedAfterIntro(t);
  };

  const startAssistant = (opts: StartAssistantOptions = {}) => {
    const t: Target = {
      personId: opts.personId,
      presetFields: opts.presetFields,
      lockFields: opts.lockFields,
      seededFromMissing: opts.seededFromMissing,
    };
    // Person-detail entry: on the desktop shell, offer the link-vs-text-back
    // choice unless the user dismissed it. Resolve capabilities first so the
    // sheet knows whether the text-back option is actionable. Off-desktop there
    // is no text-back path, so skip straight to the normal (link) flow.
    if (opts.offerTextBack && !isTextBackExplainerDismissed(explainerFlag)) {
      void getRequestCapabilities().then((caps) => {
        if (!caps.desktop) {
          // Mobile / browser: no text-back path — proceed link-only, no explainer.
          enterIntroGate(t, opts.skipIntro ?? false);
          return;
        }
        setCapabilities(caps);
        setTarget({ ...t });
        setPhase('explain');
      });
      return;
    }
    // Explainer dismissed on desktop: reuse the REMEMBERED choice the user
    // persisted with "Don't ask again". 'textback' honours their preference but
    // only when the shell can still read replies (else it degrades to link);
    // 'link' always sends the link. A legacy dismiss with no remembered choice
    // falls back to the best path the shell supports. Off-desktop → link-only.
    if (opts.offerTextBack && isTextBackExplainerDismissed(explainerFlag)) {
      const remembered = rememberedInfoRequestChoice(explainerFlag);
      void getRequestCapabilities().then((caps) => {
        // 'link' → always link; 'textback' or legacy '1' → text-back iff the
        // shell can actually read replies right now, else degrade to link.
        const textBack = remembered === 'link' ? false : caps.path2Available;
        enterIntroGate({ ...t, textBack }, opts.skipIntro ?? false);
      });
      return;
    }
    enterIntroGate(t, opts.skipIntro ?? false);
  };

  // ── explainer confirm ───────────────────────────────────────────────────────
  // The user must SELECT one of the two options; "Don't ask again" alone can't
  // exit (the explainer's Continue button enforces that). On confirm we persist
  // the CHOSEN option as the remembered default when the box is ticked, then
  // proceed down that path — website + text-back land identically downstream.
  const confirmExplainer = (choice: InfoRequestChoice, dontAskAgain: boolean) => {
    if (dontAskAgain) void setSetting(TEXT_BACK_EXPLAINER_DISMISSED_KEY, choice);
    enterIntroGate({ ...target, textBack: choice === 'textback' }, false);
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

  // The two-choice explainer (desktop only) lives in its own component so its
  // selection + "Don't ask again" state stays self-contained and unit-testable.
  // Option 1 (link) is always selectable; Option 2 (text-back) is selectable
  // only when FDA + the on-device LLM are on, otherwise it explains what to
  // enable. The user must pick one option before Continue is enabled.
  const path2 = capabilities?.path2Available ?? false;
  const explainBody = <InfoRequestExplainer path2Available={path2} onContinue={confirmExplainer} />;

  // The explain + intro phases are mutually exclusive and share one sheet (a
  // single Modal on native / Dialog on web), so the surfaces never stack; the
  // name capture is its own InputDialog.
  const sheetVisible = phase === 'explain' || phase === 'intro';
  const sheetContent = phase === 'explain' ? explainBody : phase === 'intro' ? introBody : null;
  const sheetLabel = phase === 'explain' ? 'Request updated information' : ASSISTANT_INTRO_TITLE;

  const dialog = (
    <>
      {Platform.OS === 'web' ? (
        <Dialog visible={sheetVisible} onClose={() => setPhase('idle')} label={sheetLabel}>
          {sheetContent}
        </Dialog>
      ) : (
        <Modal
          visible={sheetVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setPhase('idle')}>
          <View style={styles.backdrop}>{sheetContent}</View>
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
