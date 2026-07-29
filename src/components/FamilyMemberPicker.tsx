import { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { RELATIONSHIP_OPTIONS, type RelationshipLabel } from '@/lib/relationships';

/** How many people rows to show at once (the list stays scrollable; typing narrows it). */
const MAX_PEOPLE_ROWS = 20;

/** The chosen family member: either a LINKED person (has `relatedPersonId`) or a free-text `name`. */
export type FamilyMemberChoice = {
  relatedPersonId?: string;
  name: string;
  relationship: RelationshipLabel;
};

type Props = {
  visible: boolean;
  /** the people list to search when LINKING an existing person */
  people: readonly Person[];
  /** the person whose card this is — excluded from the link list (no self-links) */
  excludePersonId: string;
  onSubmit: (choice: FamilyMemberChoice) => void;
  onCancel: () => void;
};

type Who = { relatedPersonId?: string; name: string };

/**
 * Two-step "Add family member" flow. Step 1 picks WHO — either an existing person (searchable list
 * over the people, which LINKS them and auto-creates the reverse) or a free-text name. Step 2 picks
 * the gender-neutral relationship label. Desktop web renders as a Popover; native keeps the sheet.
 */
export function FamilyMemberPicker({ visible, people, excludePersonId, onSubmit, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const [query, setQuery] = useState('');
  const [who, setWho] = useState<Who | null>(null);

  // Reset to the first step with an empty query every time the picker (re)opens.
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional reset on (re)open
      setQuery('');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional reset on (re)open
      setWho(null);
    }
  }, [visible]);

  const trimmed = query.trim();
  const q = trimmed.toLowerCase();
  const matches = people
    .filter((p) => !p.hidden && p.id !== excludePersonId && (q === '' || p.name.toLowerCase().includes(q)))
    .slice(0, MAX_PEOPLE_ROWS);
  // Offer the typed text as a free-text name unless it exactly matches a listed person's name.
  const exactMatch = matches.some((p) => p.name.toLowerCase() === q);
  const showFreeText = trimmed.length > 0 && !exactMatch;

  const cancel = () => {
    setWho(null);
    setQuery('');
    onCancel();
  };

  const pickRelationship = (relationship: RelationshipLabel) => {
    if (!who) return;
    onSubmit({ relatedPersonId: who.relatedPersonId, name: who.name, relationship });
    setWho(null);
    setQuery('');
  };

  const whoStep = (
    <>
      <Title style={styles.heading}>Add family member</Title>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search people or type a name"
        placeholderTextColor={c.faintest}
        autoCapitalize="words"
        autoFocus
        accessibilityLabel="Search people or type a name"
        style={styles.input}
      />
      <ScrollView style={styles.options} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {matches.map((p) => (
          <Pressable
            key={p.id}
            onPress={() => setWho({ relatedPersonId: p.id, name: p.name })}
            accessibilityRole="button"
            accessibilityLabel={`Link ${p.name}`}
            style={styles.option}>
            <Body style={styles.optionText} numberOfLines={1}>
              {p.name}
            </Body>
            <Muted style={styles.optionHint}>Link</Muted>
          </Pressable>
        ))}
        {showFreeText ? (
          <Pressable
            onPress={() => setWho({ name: trimmed })}
            accessibilityRole="button"
            accessibilityLabel={`Add "${trimmed}" as a new name`}
            style={styles.option}>
            <Body style={styles.optionText} numberOfLines={1}>
              Add “{trimmed}”
            </Body>
            <Muted style={styles.optionHint}>Name only</Muted>
          </Pressable>
        ) : null}
        {matches.length === 0 && !showFreeText ? (
          <Muted style={styles.emptyHint}>Type a name to add a family member.</Muted>
        ) : null}
      </ScrollView>
      <Pressable onPress={cancel} style={styles.cancel} hitSlop={6} accessibilityRole="button">
        <Body style={styles.cancelText}>Cancel</Body>
      </Pressable>
    </>
  );

  const labelStep = who ? (
    <>
      <Title style={styles.heading} numberOfLines={1}>
        {who.name}’s relationship
      </Title>
      <Muted style={styles.subheading}>
        {who.relatedPersonId
          ? 'Links them and adds the reverse on their card.'
          : 'Added as a name on this card.'}
      </Muted>
      <ScrollView style={styles.options} showsVerticalScrollIndicator={false}>
        {RELATIONSHIP_OPTIONS.map((label) => (
          <Pressable
            key={label}
            onPress={() => pickRelationship(label)}
            accessibilityRole="button"
            accessibilityLabel={label}
            style={styles.option}>
            <Body style={styles.optionText}>{label}</Body>
          </Pressable>
        ))}
      </ScrollView>
      <Pressable
        onPress={() => setWho(null)}
        style={styles.cancel}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Back">
        <Body style={styles.cancelText}>Back</Body>
      </Pressable>
    </>
  ) : null;

  const body = who ? labelStep : whoStep;

  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={cancel}>
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <Pressable style={styles.backdrop} onPress={cancel}>
        <View style={styles.sheetWrap}>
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
    webBody: {
      gap: 6,
    },
    heading: {
      fontSize: 16,
      paddingHorizontal: 6,
      paddingTop: 4,
    },
    subheading: {
      fontSize: 12.5,
      paddingHorizontal: 6,
      paddingBottom: 6,
    },
    input: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: c.ink,
      backgroundColor: c.bg,
      marginHorizontal: 6,
      marginBottom: 6,
    },
    options: {
      maxHeight: 320,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 12,
      borderRadius: Radius.md,
    },
    optionText: {
      fontSize: 15,
      color: c.ink,
      flexShrink: 1,
    },
    optionHint: {
      fontSize: 12,
      color: c.faint,
    },
    emptyHint: {
      paddingHorizontal: 12,
      paddingVertical: 12,
      fontSize: 13,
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
