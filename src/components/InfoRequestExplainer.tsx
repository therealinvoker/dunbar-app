import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { InfoRequestChoice } from '@/lib/assistant-capabilities';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * On-device AI / Assistant brand mark. There is no vendored Apple-Intelligence
 * logo in the app (Apple's marks are trademark-restricted, mirroring the
 * iMessage/Contacts note in `brand-logos.ts`), so this is a generic
 * SF-Symbols/Material-style "sparkles" (auto_awesome) glyph — the conventional
 * neutral stand-in for on-device intelligence. Single 24×24 path so it tints
 * cleanly next to the option title. Apache-2.0 (Material Symbols) geometry.
 */
function AssistantMark({ size = 20, color }: { size?: number; color: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      accessibilityRole="image"
      accessibilityLabel="On-device assistant">
      <Path
        d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"
        fill={color}
      />
    </Svg>
  );
}

/** A small square checkbox that fills + shows a tick when checked. */
function CheckBox({ checked, color, tick }: { checked: boolean; color: string; tick: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 18 18" accessibilityElementsHidden>
      <Path
        d="M3 1h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2z"
        fill={checked ? color : 'transparent'}
        stroke={color}
        strokeWidth={1.5}
      />
      {checked ? (
        <Path
          d="M5 9.2l2.5 2.4L13 6"
          fill="none"
          stroke={tick}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </Svg>
  );
}

export type InfoRequestExplainerProps = {
  /**
   * Whether the text-back path is actually usable (desktop + FDA + on-device
   * LLM). When false, Option 2 is shown as an informational note explaining what
   * to enable rather than a selectable choice.
   */
  path2Available: boolean;
  /**
   * Fired when the user confirms with the primary action. `choice` is the
   * option they picked; `dontAskAgain` is the checkbox state — when true the
   * caller persists `choice` as the remembered default.
   */
  onContinue: (choice: InfoRequestChoice, dontAskAgain: boolean) => void;
};

/**
 * The two-choice "How should they reply?" explainer for the "Request updated
 * information" flow (desktop only). Option 1 (secure link) is always
 * selectable; Option 2 (text-back) is selectable only when `path2Available`.
 *
 * Interaction contract (locked with the product refinement):
 *  - The two options are SELECTABLE (radio-style), not immediate-action.
 *  - The primary "Continue" action stays DISABLED until one option is selected —
 *    the "Don't ask again" checkbox alone is never a valid exit.
 *  - When "Don't ask again" is checked, the chosen option is persisted as the
 *    remembered default (handled by `onContinue`), so future requests skip this
 *    explainer and reuse the choice.
 */
export function InfoRequestExplainer({ path2Available, onContinue }: InfoRequestExplainerProps) {
  const styles = useThemedStyles(makeStyles);
  const colors = useColors();
  const [selected, setSelected] = useState<InfoRequestChoice | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);

  const canContinue = selected !== null;

  return (
    <Card style={styles.card}>
      <Eyebrow>Request updated information</Eyebrow>
      <Title style={styles.title}>How should they reply?</Title>

      <Pressable
        onPress={() => setSelected('link')}
        accessibilityRole="radio"
        accessibilityState={{ selected: selected === 'link' }}
        accessibilityLabel="Send a secure link"
        style={[styles.choice, selected === 'link' && styles.choiceSelected]}>
        <View style={styles.choiceHeader}>
          <Body style={styles.choiceTitle}>Send a secure link</Body>
        </View>
        <Muted style={styles.choiceBody}>
          Your friend fills in the details on a private web page. Works everywhere.
        </Muted>
      </Pressable>

      {path2Available ? (
        <Pressable
          onPress={() => setSelected('textback')}
          accessibilityRole="radio"
          accessibilityState={{ selected: selected === 'textback' }}
          accessibilityLabel="Let them text back"
          style={[styles.choice, selected === 'textback' && styles.choiceSelected]}>
          <View style={styles.choiceHeader}>
            <AssistantMark color={colors.accent} />
            <Body style={styles.choiceTitle}>Let them text back</Body>
          </View>
          <Muted style={styles.choiceBody}>
            They can just reply by text — Dunbar reads the reply on this Mac and updates their card
            for you automatically. On-device only; nothing leaves your Mac.
          </Muted>
        </Pressable>
      ) : (
        <View style={[styles.choice, styles.choiceDisabled]}>
          <View style={styles.choiceHeader}>
            <AssistantMark color={colors.accent} />
            <Body style={styles.choiceTitle}>Let them text back</Body>
          </View>
          <Muted style={styles.choiceBody}>
            Turn on Full Disk Access and the on-device assistant in Dunbar for Mac to let friends
            reply by text and have Dunbar update their card automatically.
          </Muted>
        </View>
      )}

      <Pressable
        onPress={() => setDontAskAgain((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: dontAskAgain }}
        accessibilityLabel="Don't ask again"
        style={styles.checkboxRow}>
        <CheckBox checked={dontAskAgain} color={colors.accent} tick={colors.white} />
        <Body style={styles.checkboxLabel}>Don’t ask again</Body>
      </Pressable>

      <Pressable
        onPress={() => {
          if (selected) onContinue(selected, dontAskAgain);
        }}
        disabled={!canContinue}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canContinue }}
        accessibilityLabel="Continue"
        style={[styles.cta, !canContinue && styles.ctaDisabled]}>
        <Body style={styles.ctaText}>Continue</Body>
      </Pressable>
    </Card>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      alignSelf: 'stretch',
      gap: Spacing.sm,
      paddingVertical: Spacing.xl,
    },
    title: {
      fontSize: 18,
      marginTop: 2,
    },
    choice: {
      marginTop: Spacing.sm,
      padding: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      gap: 4,
    },
    choiceSelected: {
      borderColor: c.accent,
      borderWidth: 2,
    },
    choiceDisabled: {
      opacity: 0.6,
      backgroundColor: c.surfaceAlt,
    },
    choiceHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    choiceTitle: {
      fontSize: 14.5,
      fontWeight: '700',
      color: c.ink,
    },
    choiceBody: {
      fontSize: 12.5,
      lineHeight: 18,
    },
    checkboxRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginTop: Spacing.md,
      paddingVertical: 4,
    },
    checkboxLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    cta: {
      alignItems: 'center',
      marginTop: Spacing.sm,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    ctaDisabled: {
      opacity: 0.45,
    },
    ctaText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });
