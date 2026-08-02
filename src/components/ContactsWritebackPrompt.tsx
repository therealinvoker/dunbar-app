import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { Body, Title } from '@/components/Text';
import { Dialog } from '@/components/Dialog';
import {
  CONTACTS_WRITEBACK_PROMPT_BODY,
  CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL,
  CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL,
  CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL,
  CONTACTS_WRITEBACK_PROMPT_TITLE,
} from '@/lib/contacts-writeback-prompt';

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

type Props = {
  visible: boolean;
  /**
   * Turn write-back ON. Does NOT persist the seen flag — enabling already hides
   * the modal via the caller's live `!writebackEnabled` gate, so leaving the flag
   * unset lets the prompt re-arm if the user later disables write-back.
   */
  onEnable: () => void;
  /** Dismiss just this instance — the prompt may return on a later manual edit. */
  onNotNow: () => void;
  /** Suppress the prompt permanently (persists the seen flag) without enabling. */
  onDontAskAgain: () => void;
};

/**
 * The first manual-edit opt-in modal for "Let Dunbar update my Contacts". Shown
 * (desktop only) the FIRST time the user edits a write-back field, offering to
 * keep the matching Mac Contacts card updated with the fields they edit here.
 *
 * Two actions plus a "Don't ask again" checkbox: Enable (primary — turns
 * write-back on + requests permission; this suppresses future prompts only while
 * write-back stays on, so disabling later re-arms it) and Not now (dismiss). When
 * the checkbox is CHECKED, Not now suppresses the prompt PERMANENTLY (routes to
 * `onDontAskAgain` — the only path that persists the seen flag); when unchecked,
 * Not now leaves it armed for a later edit (routes to `onNotNow`). Matches
 * ConfirmDialog's dual path — a themed Dialog on web (the desktop shell), a
 * centered Modal on native (where it never actually surfaces).
 */
export function ContactsWritebackPrompt({ visible, onEnable, onNotNow, onDontAskAgain }: Props) {
  const styles = useThemedStyles(makeStyles);
  const colors = useColors();
  const [dontAskAgain, setDontAskAgain] = useState(false);

  // Reset the checkbox whenever the prompt is re-armed, so a fresh instance
  // starts unchecked rather than remembering a prior (dismissed) session. Done
  // during render (React's "adjust state on prop change" pattern) rather than in
  // an effect, to avoid a cascading render.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setDontAskAgain(false);
  }

  const handleNotNow = () => {
    if (dontAskAgain) onDontAskAgain();
    else onNotNow();
  };

  const body = (
    <>
      <Title style={styles.title}>{CONTACTS_WRITEBACK_PROMPT_TITLE}</Title>
      <Body style={styles.message}>{CONTACTS_WRITEBACK_PROMPT_BODY}</Body>

      <Pressable
        onPress={() => setDontAskAgain((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: dontAskAgain }}
        accessibilityLabel={CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL}
        style={styles.checkboxRow}
        hitSlop={6}>
        <CheckBox checked={dontAskAgain} color={colors.accent} tick={colors.white} />
        <Body style={styles.checkboxLabel}>{CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL}</Body>
      </Pressable>

      <View style={styles.actions}>
        <View style={styles.spacer} />
        <Pressable
          onPress={handleNotNow}
          accessibilityRole="button"
          accessibilityLabel={CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL}
          style={[styles.btn, styles.cancel]}
          hitSlop={6}>
          <Body style={styles.cancelText}>{CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL}</Body>
        </Pressable>
        <Pressable
          onPress={onEnable}
          accessibilityRole="button"
          accessibilityLabel={CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL}
          style={[styles.btn, styles.confirm]}
          hitSlop={6}>
          <Body style={styles.confirmText}>{CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL}</Body>
        </Pressable>
      </View>
    </>
  );

  if (Platform.OS === 'web') {
    return (
      <Dialog visible={visible} onClose={handleNotNow} label={CONTACTS_WRITEBACK_PROMPT_TITLE}>
        <View style={styles.card}>{body}</View>
      </Dialog>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleNotNow}>
      <Pressable style={styles.backdrop} onPress={handleNotNow}>
        <View style={styles.center}>
          <Pressable style={styles.card} onPress={() => {}}>
            {body}
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
    },
    center: {
      flex: 1,
      justifyContent: 'center',
      paddingHorizontal: Spacing.xl,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      gap: 10,
    },
    title: {
      fontSize: 17,
    },
    message: {
      fontSize: 14,
      lineHeight: 20,
    },
    checkboxRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginTop: 2,
      paddingVertical: 4,
    },
    checkboxLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 6,
    },
    // Pushes Not now + Enable to the right.
    spacer: {
      flex: 1,
    },
    btn: {
      paddingVertical: 9,
      paddingHorizontal: 16,
      borderRadius: Radius.md,
    },
    cancel: {
      backgroundColor: 'transparent',
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
    confirm: {
      backgroundColor: c.accent,
    },
    confirmText: {
      color: c.white,
      fontWeight: '600',
    },
  });
