import { useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useCustomStarters } from '@/hooks/use-custom-starters';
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

/** Synthetic category key for the user-defined "Custom" tab (kept out of the curated data). */
const CUSTOM_KEY = 'custom' as const;

/** The active tab is either a curated category or the synthetic "Custom" one. */
type ActiveKey = StarterCategoryKey | typeof CUSTOM_KEY;

/** DOM id on the starter list (web) so the themed-scrollbar CSS can target it. */
export const STARTER_LIST_SCROLL_ID = 'dunbar-starter-list-scroll';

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
 * The final tab is a user-defined "Custom" category: the user's own saved
 * openers plus an inline mini-composer to add / edit / delete them.
 *
 * Layout: the Eyebrow/Title/subhead header and the category tabs stay FIXED; only
 * the starter list scrolls (a bounded-height region), so neither the web
 * `Popover` nor the native sheet grows a panel-wide scrollbar. On web the list's
 * scrollbar is themed to the active palette (see {@link starterListScrollbarCss}).
 */
export function ConversationStarterPicker({ visible, onSelect, previewName, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const { items: customStarters, add, remove, update } = useCustomStarters();

  const [activeKey, setActiveKey] = useState<ActiveKey>(FIRST_CATEGORY_KEY);
  const [lastVisible, setLastVisible] = useState(visible);
  // Inline mini-composer state for the Custom tab. `editingIndex` null = adding a
  // new starter; a number = editing the custom starter at that index.
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);

  const closeComposer = () => {
    setComposerOpen(false);
    setDraft('');
    setEditingIndex(null);
  };

  // Reset to the first category (and drop any half-typed custom draft) each time
  // the sheet REOPENS, so it never lingers on whatever the user last browsed.
  // Done at render time (guarded by the visibility transition) rather than in an
  // effect, matching the app's pattern and avoiding a setState-in-effect cascade.
  if (visible !== lastVisible) {
    setLastVisible(visible);
    if (visible) {
      setActiveKey(FIRST_CATEGORY_KEY);
      closeComposer();
    }
  }

  const isCustom = activeKey === CUSTOM_KEY;
  const activeCategory =
    CONVERSATION_STARTER_CATEGORIES.find((category) => category.key === activeKey) ??
    CONVERSATION_STARTER_CATEGORIES[0];

  const selectTab = (key: ActiveKey) => {
    setActiveKey(key);
    closeComposer();
  };

  const openAddComposer = () => {
    setEditingIndex(null);
    setDraft('');
    setComposerOpen(true);
  };

  const openEditComposer = (index: number, text: string) => {
    setEditingIndex(index);
    setDraft(text);
    setComposerOpen(true);
  };

  const saveDraft = () => {
    if (!draft.trim()) return;
    if (editingIndex != null) {
      update(editingIndex, draft);
    } else {
      add(draft);
    }
    closeComposer();
  };

  const removeCustom = (index: number) => {
    remove(index);
    closeComposer();
  };

  const customContent = (
    <>
      {composerOpen ? (
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Write a starter… use {firstname} to greet by name"
            placeholderTextColor={c.muted}
            multiline
            autoFocus
            accessibilityLabel="Custom starter text"
          />
          <View style={styles.composerButtons}>
            <Pressable
              onPress={closeComposer}
              style={styles.composerButton}
              accessibilityRole="button"
              accessibilityLabel="Cancel editing starter">
              <Body style={[styles.composerButtonText, { color: c.muted }]}>Cancel</Body>
            </Pressable>
            <Pressable
              onPress={saveDraft}
              style={[styles.composerButton, styles.saveButton]}
              accessibilityRole="button"
              accessibilityLabel={editingIndex != null ? 'Save starter' : 'Add starter'}>
              <Body style={[styles.composerButtonText, { color: c.white }]}>
                {editingIndex != null ? 'Save' : 'Add'}
              </Body>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          onPress={openAddComposer}
          style={styles.addRow}
          accessibilityRole="button"
          accessibilityLabel="Add your own starter">
          <Body style={[styles.addRowText, { color: c.accent }]}>＋ Add your own…</Body>
        </Pressable>
      )}

      {!composerOpen && customStarters.length === 0 ? (
        <Muted style={styles.emptyState}>Add your own go-to openers…</Muted>
      ) : null}

      {customStarters.map((starter, index) => {
        // Preview only: resolve `{firstname}` for display; `onSelect` still hands
        // back the RAW `starter`, and edits keep the token intact.
        const preview = personalizeStarter(starter, previewName ?? '');
        return (
          <View key={`${starter}-${index}`} style={styles.customRow}>
            <Pressable
              onPress={() => onSelect(starter)}
              style={styles.customSelect}
              accessibilityRole="button"
              accessibilityLabel={`Use starter: ${preview}`}>
              <Body style={styles.starterText}>{preview}</Body>
            </Pressable>
            <View style={styles.rowActions}>
              <Pressable
                onPress={() => openEditComposer(index, starter)}
                style={styles.actionButton}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Edit custom starter: ${preview}`}>
                <Body style={[styles.actionText, { color: c.muted }]}>Edit</Body>
              </Pressable>
              <Pressable
                onPress={() => removeCustom(index)}
                style={styles.actionButton}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Delete custom starter: ${preview}`}>
                <Body style={[styles.actionText, { color: c.danger }]}>Delete</Body>
              </Pressable>
            </View>
          </View>
        );
      })}
    </>
  );

  const curatedContent = activeCategory.starters.map((starter) => {
    // Preview only: resolve `{firstname}` so the list never shows the literal
    // token. `onSelect` still hands back the RAW `starter` so per-recipient
    // personalization at send time is unchanged.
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
  });

  // Shared inner content — identical on native and web. The Grabber is a
  // bottom-sheet drag affordance and stays native-only.
  const body = (
    <>
      <Eyebrow style={styles.eyebrow}>Conversation starter</Eyebrow>
      <Title style={styles.heading}>Pick something to say</Title>
      <Muted style={styles.subhead}>
        Choose a starter to prefill your message — finish any “…” in your own words.
      </Muted>

      {/* The category pills wrap onto multiple rows (typically two on a phone)
          so the whole tone set is visible at once — no horizontal scrolling, and
          it reflows responsively across widths as chips flow into new rows. */}
      <View style={styles.tabs}>
        {CONVERSATION_STARTER_CATEGORIES.map((category) => {
          const active = category.key === activeKey;
          return (
            <Pressable
              key={category.key}
              onPress={() => selectTab(category.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${category.label} starters`}
              style={[styles.tab, active && styles.tabActive]}>
              <Body style={[styles.tabText, active && styles.tabTextActive]}>{category.label}</Body>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => selectTab(CUSTOM_KEY)}
          accessibilityRole="button"
          accessibilityState={{ selected: isCustom }}
          accessibilityLabel="Custom starters"
          style={[styles.tab, isCustom && styles.tabActive]}>
          <Body style={[styles.tabText, isCustom && styles.tabTextActive]}>Custom</Body>
        </Pressable>
      </View>

      {/* Theme the list's scrollbar to the active palette (web only) so it never
          falls back to the default light OS bar in dark mode — the same mechanism
          the global search / conversation list use, scoped by DOM id. */}
      {Platform.OS === 'web' ? <style>{starterListScrollbarCss(c)}</style> : null}
      <ScrollView
        id={STARTER_LIST_SCROLL_ID}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}>
        {isCustom ? customContent : curatedContent}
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

/**
 * Themed-scrollbar CSS for the starter list (WEB ONLY), mirroring the global
 * search dropdown / conversation list: the STANDARD `scrollbar-width` /
 * `scrollbar-color` (honored by the desktop Electron/Chromium shell and Firefox)
 * PLUS the `::-webkit-scrollbar` pseudo-elements for older WebKit. Token-driven —
 * a thin `borderStrong` thumb on a transparent track with a `muted` hover — so it
 * FOLLOWS the active light/dark palette. Scoped to the list by its DOM id.
 */
export function starterListScrollbarCss(c: Palette): string {
  const sel = `#${STARTER_LIST_SCROLL_ID}`;
  return `
${sel} {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
${sel}::-webkit-scrollbar { width: 10px; height: 10px; }
${sel}::-webkit-scrollbar-track { background: transparent; }
${sel}::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
${sel}::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
${sel}::-webkit-scrollbar-corner { background: transparent; }
`;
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
    tabs: {
      // Wrap the pills onto multiple rows (two on most phone widths) so the full
      // tone set is visible without a horizontal scroller. Center each pill on the
      // cross axis and give the rows vertical breathing room so the tallest
      // (selected) pill is never clipped; `gap` spaces chips within and between rows.
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 8,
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
      // Bound the ONLY scroll region so the header + tabs stay pinned above it and
      // neither the web Popover nor the native sheet grows its own scrollbar.
      maxHeight: 360,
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
    // --- Custom tab ---------------------------------------------------------
    addRow: {
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    addRowText: {
      fontSize: 14.5,
      lineHeight: 20,
      fontWeight: '600',
    },
    emptyState: {
      fontSize: 13,
      paddingHorizontal: 4,
      paddingVertical: 8,
    },
    composer: {
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      padding: 10,
      gap: 8,
    },
    input: {
      minHeight: 60,
      fontSize: 14.5,
      lineHeight: 20,
      color: c.ink,
      textAlignVertical: 'top',
    },
    composerButtons: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
    },
    composerButton: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: Radius.pill,
    },
    saveButton: {
      backgroundColor: c.accent,
    },
    composerButtonText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
    },
    customRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    customSelect: {
      flex: 1,
      paddingVertical: 3,
    },
    rowActions: {
      flexDirection: 'row',
      gap: 12,
    },
    actionButton: {
      paddingVertical: 4,
    },
    actionText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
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
