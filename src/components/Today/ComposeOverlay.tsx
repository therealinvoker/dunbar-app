import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Avatar } from '@/components/Avatar';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { createOrRestoreManualPerson } from '@/data/repository';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  filterComposeCircles,
  filterComposeContacts,
  looksLikePhoneQuery,
  numberIsKnown,
} from '@/lib/today-stream/compose-recipients';

/** Pencil-in-a-square — the universal "compose / new message" glyph (see the header button). */
export function ComposeGlyph({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M15.5 4.5 19.5 8.5 9 19H5v-4L15.5 4.5Z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <Path d="M13.6 6.4 17.6 10.4" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

/** The circular compose button that sits in the inbox header and opens {@link ComposeOverlay}. */
export function ComposeButton({ onPress }: { onPress: () => void }) {
  const styles = useThemedStyles(makeButtonStyles);
  const c = useColors();
  return (
    <Pressable
      testID="compose-button"
      accessibilityRole="button"
      accessibilityLabel="New message"
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}>
      <ComposeGlyph size={20} color={c.ink} />
    </Pressable>
  );
}

type Props = {
  onClose: () => void;
  /** Open a person's full chat (history + compose bar) — two-pane select or single-pane navigate. */
  onOpenPerson: (personId: string) => void;
};

/**
 * "New message" compose window (launched from the inbox header's {@link ComposeButton}).
 * Mounted only while open (the parent conditionally renders it), so every open
 * starts from a clean slate with no reset bookkeeping.
 *
 * It is purely a RECIPIENT PICKER — it never composes inline. Picking anyone opens
 * their real inbox thread (message history + the pane's own compose bar), which is
 * where the actual send happens:
 *  1. Search people by name / email / phone → open that person's chat.
 *  2. A raw number not in Dunbar yet → create the contact (seeded with the number
 *     as an editable name) and open ITS chat, so history + reply live in one place.
 *  3. A circle quick-pick → the "Message all" broadcast composer (`/message-circle`).
 */
export function ComposeOverlay({ onClose, onOpenPerson }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();
  const circles = useCircles();

  const [query, setQuery] = useState('');
  // Guards the async contact-create for a raw number against a double-tap.
  const [busy, setBusy] = useState(false);

  const matches = useMemo(() => filterComposeContacts(people, query), [people, query]);

  // Offer a raw-number recipient only when the query is phone-shaped and no exact
  // contact already owns that number (a match already covers the known case).
  const rawNumberOffer = useMemo(() => {
    if (!looksLikePhoneQuery(query)) return null;
    return numberIsKnown(people, query) ? null : query.trim();
  }, [people, query]);

  // Member count per circle, shown on each quick-pick chip so reach is visible
  // (including "0" — we still surface an empty circle so it's never hidden).
  const circleCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of people) counts[p.circle] = (counts[p.circle] ?? 0) + 1;
    return counts;
  }, [people]);

  // Circle quick-picks shown as chips under the "To" field: every circle at rest,
  // narrowed by label as the user types (so typing "inner" leaves just Inner). The
  // intake "New Friends" bucket is excluded — it's the unsorted inbox, not a target.
  const circleOptions = useMemo(
    () => filterComposeCircles(circles, query).filter((cir) => cir.key !== INTAKE_CIRCLE_KEY),
    [circles, query],
  );

  // A circle hands off to the existing "Message all" broadcast composer, then closes.
  const openCircle = (key: string) => {
    router.push(`/message-circle?circle=${encodeURIComponent(key)}`);
    onClose();
  };

  // Picking an existing person opens their full inbox thread (history + compose bar).
  const pickPerson = (person: Person) => {
    onOpenPerson(person.id);
    onClose();
  };

  // A brand-new number: create the contact (seeded with the number as an editable
  // name) so it has a thread, then open that chat — no inline send here anymore.
  const pickNumber = async (number: string) => {
    if (busy) return;
    setBusy(true);
    const digits = number.trim();
    const { id } = await createOrRestoreManualPerson({ name: digits, phone: digits }).catch(() => ({
      id: undefined as string | undefined,
    }));
    if (id) onOpenPerson(id);
    onClose();
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close compose">
        {/* Stop backdrop taps from closing when they land on the card. */}
        <Pressable style={styles.card} onPress={() => {}} accessibilityLabel="New message">
          <View style={styles.headerRow}>
            <Title style={styles.title}>New message</Title>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={8}
              style={styles.closeBtn}>
              <Body style={styles.closeText}>Done</Body>
            </Pressable>
          </View>

          {/* To: field */}
          <View style={styles.field}>
            <Eyebrow style={styles.label}>To</Eyebrow>
            <View style={styles.toRow}>
              <TextInput
                testID="compose-to-input"
                value={query}
                onChangeText={setQuery}
                placeholder="Name or phone number"
                placeholderTextColor={c.faintest}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                style={styles.input}
              />
            </View>
          </View>

          {/* Quick-pick: message a whole circle (its members via the "Message all" broadcast). */}
          {circleOptions.length > 0 ? (
            <View style={styles.quickPick}>
              <Eyebrow style={styles.quickPickLabel}>Message a circle</Eyebrow>
              <View style={styles.chipRow}>
                {circleOptions.map((cir) => (
                  <Pressable
                    key={`circle-${cir.key}`}
                    testID={`compose-circle-${cir.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Message everyone in ${cir.label}`}
                    onPress={() => openCircle(cir.key)}
                    style={({ pressed }) => [styles.circleChip, pressed && styles.circleChipPressed]}>
                    <View style={[styles.circleChipDot, { backgroundColor: cir.color }]} />
                    <Body style={styles.circleChipText} numberOfLines={1}>
                      {cir.label}
                    </Body>
                    <Muted style={styles.circleChipCount}>{circleCounts[cir.key] ?? 0}</Muted>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* People suggestions / raw-number affordance — tap opens their chat. */}
          {matches.length > 0 || rawNumberOffer ? (
            <ScrollView style={styles.matchList} keyboardShouldPersistTaps="handled">
              {matches.map((p) => (
                <Pressable
                  key={p.id}
                  testID={`compose-match-${p.id}`}
                  onPress={() => pickPerson(p)}
                  style={({ pressed }) => [styles.matchRow, pressed && styles.rowPressed]}>
                  <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={32} />
                  <View style={styles.matchBody}>
                    <Body style={styles.matchName} numberOfLines={1}>
                      {displayName(p.name)}
                    </Body>
                    {p.phone || p.email ? (
                      <Muted style={styles.matchSub} numberOfLines={1}>
                        {p.phone ?? p.email}
                      </Muted>
                    ) : null}
                  </View>
                </Pressable>
              ))}
              {rawNumberOffer ? (
                <Pressable
                  testID="compose-raw-number"
                  onPress={() => pickNumber(rawNumberOffer)}
                  style={({ pressed }) => [styles.matchRow, pressed && styles.rowPressed]}>
                  <View style={styles.rawNumberIcon}>
                    <ComposeGlyph size={16} color={c.accent} />
                  </View>
                  <View style={styles.matchBody}>
                    <Body style={styles.matchName} numberOfLines={1}>
                      Message {rawNumberOffer}
                    </Body>
                    <Muted style={styles.matchSub} numberOfLines={1}>
                      Not in Dunbar yet — we&apos;ll add them and open the chat
                    </Muted>
                  </View>
                </Pressable>
              ) : null}
            </ScrollView>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeButtonStyles = (c: Palette) =>
  StyleSheet.create({
    button: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    buttonPressed: {
      backgroundColor: c.accentWash,
    },
  });

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.35)',
      alignItems: 'center',
      // Web: anchor the card near the top so the suggestion list (and, later, the
      // channel/message fields) FILL DOWNWARD — the header and "To" input keep a
      // fixed position instead of re-centering as the card grows. Native keeps the
      // bottom-sheet convention.
      justifyContent: Platform.OS === 'web' ? 'flex-start' : 'flex-end',
      paddingHorizontal: Platform.OS === 'web' ? Spacing.xl : 0,
      paddingTop: Platform.OS === 'web' ? 96 : 0,
      paddingBottom: Platform.OS === 'web' ? Spacing.xl : 0,
    },
    card: {
      width: '100%',
      maxWidth: 460,
      backgroundColor: c.bg,
      borderRadius: Platform.OS === 'web' ? Radius.lg : 0,
      borderTopLeftRadius: Radius.lg,
      borderTopRightRadius: Radius.lg,
      borderWidth: Platform.OS === 'web' ? 1 : 0,
      borderColor: c.borderStrong,
      padding: Spacing.xl,
      gap: Spacing.md,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    title: {
      fontSize: 18,
    },
    closeBtn: {
      paddingHorizontal: Spacing.sm,
      paddingVertical: 4,
    },
    closeText: {
      fontSize: 15,
      fontWeight: '700',
      color: c.accent,
    },
    field: {
      gap: 6,
    },
    label: {
      fontSize: 11,
    },
    toRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    input: {
      flex: 1,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 13,
      paddingVertical: 12,
      fontSize: 16,
      color: c.ink,
      backgroundColor: c.surface,
    },
    matchList: {
      maxHeight: 220,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      backgroundColor: c.surface,
    },
    matchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    rowPressed: {
      backgroundColor: c.accentWash,
    },
    matchBody: {
      flex: 1,
      gap: 2,
    },
    matchName: {
      fontSize: 15,
      fontWeight: '600',
      color: c.ink,
    },
    matchSub: {
      fontSize: 12,
      color: c.inkSecondary,
    },
    rawNumberIcon: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.accentWash,
    },
    quickPick: {
      gap: 8,
    },
    quickPickLabel: {
      fontSize: 11,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.sm,
    },
    circleChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingLeft: 10,
      paddingRight: 11,
      paddingVertical: 7,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    circleChipPressed: {
      backgroundColor: c.accentWash,
    },
    circleChipDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    circleChipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    circleChipCount: {
      fontSize: 12,
      color: c.inkSecondary,
    },
  });
