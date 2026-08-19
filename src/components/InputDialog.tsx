import { useEffect, useState } from 'react';
import {
  type KeyboardTypeOptions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { Body, Title } from '@/components/Text';
import { Dialog } from '@/components/Dialog';

type Props = {
  visible: boolean;
  title: string;
  message?: string;
  placeholder?: string;
  initialValue?: string;
  submitLabel?: string;
  keyboardType?: KeyboardTypeOptions;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  /** Render a taller, multi-line input (e.g. for free-form text). */
  multiline?: boolean;
  /**
   * Optional action shown left of Cancel/Save (e.g. "Request"). Only rendered
   * when both `secondaryLabel` and `onSecondary` are provided; it's independent
   * of the input value, so it works even when the field is empty.
   */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /**
   * Optional prominent action rendered ABOVE the input (e.g. "Email them") —
   * the recommended first choice, offered before the input path. Only rendered
   * when both `topOptionLabel` and `onTopOption` are provided.
   */
  topOptionLabel?: string;
  onTopOption?: () => void;
  /**
   * Small muted lead-in caption shown ABOVE the top option (e.g. "Try their
   * email in Messages"), framing what the button does. Only rendered alongside
   * a present `topOptionLabel`/`onTopOption`.
   */
  topOptionCaption?: string;
  /**
   * Small muted label shown between the top option and the input (e.g.
   * "otherwise,"). Only rendered when `topOptionLabel`/`onTopOption` are present.
   */
  dividerLabel?: string;
  onCancel: () => void;
  onSubmit: (value: string) => void;
};

/**
 * A small, theme-aware text-input dialog that works on both iOS and Android
 * (unlike `Alert.prompt`, which is iOS-only). Submitting trims the value and
 * is disabled when empty.
 */
export function InputDialog({
  visible,
  title,
  message,
  placeholder,
  initialValue = '',
  submitLabel = 'Save',
  keyboardType = 'default',
  autoCapitalize = 'none',
  multiline = false,
  secondaryLabel,
  onSecondary,
  topOptionLabel,
  onTopOption,
  topOptionCaption,
  dividerLabel,
  onCancel,
  onSubmit,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const [value, setValue] = useState(initialValue);

  // Reset the field each time the dialog is (re)opened.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentionally reset the field to initialValue when the dialog (re)opens
    if (visible) setValue(initialValue);
  }, [visible, initialValue]);

  const trimmed = value.trim();
  const submit = () => {
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  // Shared card content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>{title}</Title>
      {message ? <Body style={styles.message}>{message}</Body> : null}

      {topOptionLabel && onTopOption ? (
        <>
          {topOptionCaption ? (
            <Body style={styles.topOptionCaption}>{topOptionCaption}</Body>
          ) : null}
          <Pressable
            onPress={onTopOption}
            style={[styles.btn, styles.topOption]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={topOptionLabel}>
            <Body style={styles.topOptionText}>{topOptionLabel}</Body>
          </Pressable>
          {dividerLabel ? <Body style={styles.dividerLabel}>{dividerLabel}</Body> : null}
        </>
      ) : null}

      <TextInput
        value={value}
        onChangeText={setValue}
        placeholder={placeholder}
        placeholderTextColor={c.faintest}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={multiline}
        autoFocus
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : 'center'}
        returnKeyType={multiline ? 'default' : 'done'}
        onSubmitEditing={multiline ? undefined : submit}
        style={[styles.input, multiline && styles.inputMultiline]}
      />

      <View style={styles.actions}>
        {secondaryLabel && onSecondary ? (
          <View style={styles.leftActions}>
            <Pressable
              onPress={onSecondary}
              style={[styles.btn, styles.secondary]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={secondaryLabel}>
              <Body style={styles.secondaryText}>{secondaryLabel}</Body>
            </Pressable>
          </View>
        ) : null}
        <Pressable
          onPress={onCancel}
          style={[styles.btn, styles.cancel]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Cancel">
          <Body style={styles.cancelText}>Cancel</Body>
        </Pressable>
        <Pressable
          onPress={submit}
          disabled={!trimmed}
          style={[styles.btn, styles.save, !trimmed && styles.saveDisabled]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={submitLabel}
          accessibilityState={{ disabled: !trimmed }}>
          <Body style={styles.saveText}>{submitLabel}</Body>
        </Pressable>
      </View>
    </>
  );

  // Desktop web: a centered themed dialog instead of a native Modal.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible={visible} onClose={onCancel} label={title}>
        <View style={styles.card}>{body}</View>
      </Dialog>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.center}>
          {/* Stop taps inside the card from dismissing the modal. */}
          <Pressable style={styles.card} onPress={() => {}}>
            {body}
          </Pressable>
        </KeyboardAvoidingView>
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
      gap: 12,
    },
    title: {
      fontSize: 17,
    },
    message: {
      fontSize: 14,
    },
    // Small muted lead-in caption above the top option (e.g. "Try their email
    // in Messages"), framing the accent button below it.
    topOptionCaption: {
      fontSize: 13,
      color: c.muted,
    },
    // The prominent "recommended first" action above the input (e.g. "Email
    // them"): a full-width accent-filled button.
    topOption: {
      backgroundColor: c.accent,
      alignItems: 'center',
    },
    topOptionText: {
      color: c.white,
      fontWeight: '600',
    },
    // Muted "otherwise," label bridging the top option and the input path.
    dividerLabel: {
      fontSize: 13,
      color: c.muted,
    },
    input: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 13,
      paddingVertical: 12,
      fontSize: 16,
      color: c.ink,
      backgroundColor: c.bg,
    },
    inputMultiline: {
      minHeight: 96,
      paddingTop: 12,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 2,
    },
    // Groups the left-aligned action ("Request") and pushes it away from
    // Cancel/Save. Wraps on narrow modals.
    leftActions: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      marginRight: 'auto',
      flexShrink: 1,
    },
    btn: {
      paddingVertical: 9,
      paddingHorizontal: 16,
      borderRadius: Radius.md,
    },
    secondary: {
      backgroundColor: 'transparent',
    },
    secondaryText: {
      color: c.accent,
      fontWeight: '600',
    },
    cancel: {
      backgroundColor: 'transparent',
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
    save: {
      backgroundColor: c.accent,
    },
    saveDisabled: {
      opacity: 0.45,
    },
    saveText: {
      color: c.white,
      fontWeight: '600',
    },
  });
