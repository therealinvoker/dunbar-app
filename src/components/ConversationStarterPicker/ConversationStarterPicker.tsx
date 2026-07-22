import { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  CONVERSATION_STARTER_CATEGORIES,
  personalizeStarter,
  type StarterCategoryKey,
} from '@/lib/conversation-starters';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /**
   * Called with the RAW starter template (the `{firstname}` token is left in
   * place). Single reach-out callers personalize it for the person; Message-all
   * keeps the token so it personalizes per recipient at send time.
   */
  onSelect: (template: string) => void;
  /**
   * Recipient name used ONLY to render the preview naturally — each starter is
   * shown through `personalizeStarter` so `{firstname}` never appears literally.
   * When known (single reach-out) the person's name resolves to their first
   * name; when omitted (Message-all, which has many recipients) the shared
   * no-name fallback ("there") is used. This never affects the value returned by
   * `onSelect`, which is always the raw template.
   */
  previewName?: string;
  onCancel: () => void;
};

const FIRST_CATEGORY_KEY = CONVERSATION_STARTER_CATEGORIES[0].key;

/**
 * A slide-up bottom-sheet for browsing conversation starters by category and
 * picking one to prefill an outgoing message. Presented as an inline `Modal`
 * (the same value-returning pattern as `CirclePicker` / `InvitePicker`) so the
 * chosen text can be handed straight back to any caller via `onSelect` — the
 * reach-out hook (used from list cards and the person sheet) and the Message-all
 * composer both need the result inline, which a route modal can't cleanly return.
 * Mirrors the app's sheet chrome: a `Grabber` on top, tap-outside / Cancel to
 * dismiss, slide-from-bottom animation.
 *
 * UX pattern: a horizontal segmented control of categories with the starters for
 * the active category listed below — the cleanest of the app's existing picker
 * patterns for a shallow, browsable set (no nested navigation to back out of).
 */
export function ConversationStarterPicker({ visible, onSelect, previewName, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const [activeKey, setActiveKey] = useState<StarterCategoryKey>(FIRST_CATEGORY_KEY);
  const [lastVisible, setLastVisible] = useState(visible);

  // Reset to the first category each time the sheet REOPENS, so it never lingers
  // on whatever the user last browsed. Done at render time (guarded by the
  // visibility transition) rather than in an effect, matching the app's pattern
  // and avoiding a setState-in-effect cascade.
  if (visible !== lastVisible) {
    setLastVisible(visible);
    if (visible) setActiveKey(FIRST_CATEGORY_KEY);
  }

  const activeCategory =
    CONVERSATION_STARTER_CATEGORIES.find((category) => category.key === activeKey) ??
    CONVERSATION_STARTER_CATEGORIES[0];

  // Shared inner content — identical on native and web. The Grabber is a
  // bottom-sheet drag affordance and stays native-only.
  const body = (
    <>
      <Eyebrow style={styles.eyebrow}>Conversation starter</Eyebrow>
      <Title style={styles.heading}>Pick something to say</Title>
      <Muted style={styles.subhead}>
        Choose a starter to prefill your message — finish any “…” in your own words.
      </Muted>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabs}
        style={styles.tabsRow}>
        {CONVERSATION_STARTER_CATEGORIES.map((category) => {
          const active = category.key === activeKey;
          return (
            <Pressable
              key={category.key}
              onPress={() => setActiveKey(category.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${category.label} starters`}
              style={[styles.tab, active && styles.tabActive]}>
              <Body style={[styles.tabText, active && styles.tabTextActive]}>{category.label}</Body>
            </Pressable>
          );
        })}
      </ScrollView>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}>
        {activeCategory.starters.map((starter) => {
          // Preview only: resolve `{firstname}` so the list never shows the
          // literal token. `onSelect` still hands back the RAW `starter` so
          // per-recipient personalization at send time is unchanged.
          const preview = personalizeStarter(starter, previewName ?? '');
          return (
            <Pressable
              key={starter}
              onPress={() => onSelect(starter)}
              accessibilityRole="button"
              accessibilityLabel={`Use starter: ${preview}`}
              style={styles.starter}>
              <Body style={styles.starterText}>{preview}</Body>
            </Pressable>
          );
        })}
      </ScrollView>

      <Pressable
        onPress={onCancel}
        style={styles.cancel}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Cancel">
        <Body style={[styles.cancelText, { color: c.muted }]}>Cancel</Body>
      </Pressable>
    </>
  );

  // Desktop web: a themed popover near the trigger instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={onCancel}>
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel="Dismiss">
        {/* Stop taps inside the sheet from dismissing it. */}
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Grabber />
          {body}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: Radius.xl,
      borderTopRightRadius: Radius.xl,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xl,
      maxHeight: '85%',
    },
    // Web (Popover) body — the Popover supplies the card chrome + padding.
    webBody: {
      paddingTop: 2,
    },
    eyebrow: {
      marginTop: 4,
    },
    heading: {
      fontSize: 20,
      marginTop: 4,
    },
    subhead: {
      fontSize: 13,
      marginTop: 6,
      marginBottom: Spacing.md,
    },
    tabsRow: {
      flexGrow: 0,
    },
    tabs: {
      // Center the pills on the cross axis and give the row real vertical
      // breathing room so the tallest (selected) pill is never clipped top or
      // bottom as the row scrolls horizontally.
      alignItems: 'center',
      gap: 8,
      paddingVertical: 8,
      paddingRight: Spacing.lg,
    },
    tab: {
      justifyContent: 'center',
      minHeight: 36,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    tabActive: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    tabText: {
      fontSize: 13,
      // Constrain the line box to the label so the inherited Body line-height
      // (22) can't push the glyphs past the pill's padding.
      lineHeight: 18,
      fontWeight: '600',
      color: c.muted,
    },
    tabTextActive: {
      color: c.white,
    },
    list: {
      marginTop: Spacing.md,
    },
    listContent: {
      gap: 8,
      paddingBottom: 4,
    },
    starter: {
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
    },
    starterText: {
      fontSize: 14.5,
      lineHeight: 20,
      color: c.ink,
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: Spacing.sm,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
