import { useRouter } from 'expo-router';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { CircleList } from '@/components/CircleList';
import { Pill } from '@/components/Pill';
import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import type { PersonSharedCircleLink } from '@/hooks/use-person-shared-circles';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';

/**
 * Circle keys never offered as a move destination. The intake ("New and
 * Updated") circle is a triage inbox contacts are filed OUT of — you can't move
 * someone INTO it — so it's excluded from every move-to picker.
 */
const MOVE_EXCLUDE_KEYS: readonly CircleKey[] = [INTAKE_CIRCLE_KEY];

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name?: string;
  current?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
  /**
   * The SHARED (pooled) circles this device belongs to, with the person's
   * membership flag — folded into this picker so personal and shared circle
   * membership are managed in one place. Omitted (or empty) hides the shared
   * section entirely. Unlike the single-select personal circles above, these are
   * multi-select toggles: a friend can be shared into MANY shared circles at once
   * (Case B), independent of their one personal circle.
   */
  sharedCircles?: readonly PersonSharedCircleLink[];
  /**
   * Link (next=true) or unlink (next=false) the person to/from a shared circle.
   * This is the COPY-TO-POOL contribution path (contribute/withdraw), NOT a
   * personal-circle reassignment — it must never route through `onSelect`.
   */
  onToggleShared?: (sharedCircleId: string, next: boolean) => void;
};

/** A theme-aware sheet for moving a person into a different circle. */
export function CirclePicker({
  visible,
  name,
  current,
  onSelect,
  onCancel,
  sharedCircles,
  onToggleShared,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();

  const addCircle = () => {
    // Close the sheet first, then open the add-circle screen.
    onCancel();
    router.push('/new-circle');
  };

  const who = name ?? 'this person';

  // Shared inner content — identical on native and web so the two branches stay
  // in sync. Native wraps it in the bottom-sheet chrome; web (desktop) renders it
  // in a Popover anchored to the trigger.
  const body = (
    <>
      <View style={styles.headerRow}>
        <Title style={styles.heading}>{name ? `Move ${name} to…` : 'Move to circle'}</Title>
        <Pressable
          onPress={addCircle}
          style={styles.addBtn}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Create a new circle">
          <Body style={styles.addBtnText}>＋ New circle</Body>
        </Pressable>
      </View>

      <ScrollView style={styles.options} showsVerticalScrollIndicator={false}>
        {/* The live registry (built-ins + user-created) drives the options
            via CircleList's default, so a newly-added circle appears here.
            The intake ("New Friends") circle is excluded — it's never a
            move destination. */}
        <CircleList selected={current} onSelect={onSelect} excludeKeys={MOVE_EXCLUDE_KEYS} />

        {/* Shared (pooled) circles this device belongs to, folded into the same
            picker so ALL circle membership — personal and shared — is managed in
            one place. These are multi-select TOGGLES (a friend can be shared into
            many at once) and are visually set apart with a "Shared" badge; tapping
            contributes/withdraws the person via the copy-to-pool path (never a
            personal-circle reassignment). An empty list still renders the section,
            explaining that the device belongs to no shared circles; omitting the
            prop entirely (a picker with no shared support) renders nothing. */}
        {sharedCircles ? (
          <View style={styles.sharedSection}>
            <Muted style={styles.sharedSectionLabel}>Shared circles</Muted>
            {sharedCircles.length === 0 ? (
              // Empty state: the device belongs to no shared circles at all, so there is
              // nothing to contribute to. Say so rather than leaving a bare header.
              <Muted style={styles.sharedEmpty}>
                You&apos;re not in any shared circles yet. Share a circle to pool contacts with
                someone.
              </Muted>
            ) : null}
            {sharedCircles.map((link) => {
              const selected = link.isMember;
              // A circle that's shared but never joined here has no key to publish under, so it
              // reads as an explanation instead of a toggle (the shared-circle detail screen makes
              // the same "Not on this device yet" degradation).
              if (link.onThisDevice === false) {
                return (
                  <View
                    key={link.sharedCircleId}
                    accessibilityLabel={`${link.name}. Shared, but not on this device yet.`}
                    style={[styles.sharedRow, styles.sharedRowInert]}>
                    <View style={[styles.sharedDot, { backgroundColor: c.faint }]} />
                    <View style={styles.sharedText}>
                      <Title style={styles.sharedName} numberOfLines={1}>
                        {link.name}
                      </Title>
                      <Pill label="Shared" tone="calm" />
                    </View>
                    <Muted style={styles.sharedNote}>Not on this device yet</Muted>
                  </View>
                );
              }
              return (
                <Pressable
                  key={link.sharedCircleId}
                  onPress={() => onToggleShared?.(link.sharedCircleId, !selected)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={
                    selected
                      ? `Sharing ${who} with ${link.name}. Tap to stop.`
                      : `Tap to share ${who} with ${link.name}.`
                  }
                  style={[styles.sharedRow, selected && styles.sharedRowActive]}>
                  <View style={[styles.sharedDot, { backgroundColor: c.accent }]} />
                  <View style={styles.sharedText}>
                    <Title style={styles.sharedName} numberOfLines={1}>
                      {link.name}
                    </Title>
                    <Pill label="Shared" tone="calm" />
                  </View>
                  {/* A joined-and-sharing row names its action outright — "remove from a shared
                      circle" is the thing users come here for, and a bare ✓ never said it. */}
                  {selected ? <Body style={styles.sharedCheck}>✓ Remove</Body> : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>

      <Pressable onPress={onCancel} style={styles.cancel} hitSlop={6}>
        <Body style={styles.cancelText}>Cancel</Body>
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
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <View style={styles.sheetWrap}>
          {/* Stop taps inside the sheet from dismissing it. */}
          <Pressable style={styles.sheet} onPress={() => {}}>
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
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.md,
      gap: 6,
    },
    // Web (Popover) body — the Popover supplies the card chrome + padding, so we
    // only need the inter-row spacing the sheet used to provide.
    webBody: {
      gap: 6,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
    heading: {
      flex: 1,
      fontSize: 16,
    },
    // Pinned in the sheet header (top-right) so it never scrolls off / gets cut.
    addBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    addBtnText: {
      color: c.accent,
      fontWeight: '700',
      fontSize: 13,
    },
    // Cap the list height so a long registry stays scrollable inside the sheet.
    options: {
      maxHeight: 380,
    },
    // The shared-circles group sits below the personal circle list, set apart by a
    // top divider so the two membership models read as distinct within one picker.
    sharedSection: {
      marginTop: 8,
      paddingTop: 4,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    sharedSectionLabel: {
      paddingHorizontal: 12,
      paddingTop: 8,
      paddingBottom: 4,
      fontSize: 12,
      fontWeight: '600',
    },
    // Mirrors CircleList's option row so shared rows sit flush with the personal
    // circles above; the "Shared" badge is what tells them apart.
    sharedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
    },
    sharedRowActive: {
      backgroundColor: c.surfaceAlt,
    },
    // A shared-but-unjoined row is informational, not tappable — dim it so it never reads as an
    // available destination.
    sharedRowInert: {
      opacity: 0.6,
    },
    sharedNote: {
      fontSize: 12,
    },
    sharedEmpty: {
      paddingHorizontal: 12,
      paddingBottom: 8,
      fontSize: 12.5,
      lineHeight: 18,
    },
    sharedDot: {
      width: 12,
      height: 12,
      borderRadius: 6,
    },
    sharedText: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    sharedName: {
      fontSize: 15,
      flexShrink: 1,
    },
    sharedCheck: {
      color: c.accent,
      fontSize: 16,
      fontWeight: '700',
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 4,
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
  });
