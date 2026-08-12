import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';

import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { BirthdayValue, Person } from '@/data/types';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { parseBirthdayInput } from '@/lib/birthday-input';
import { RELATIONSHIP_OPTIONS, type RelationshipLabel } from '@/lib/relationships';

/** How many people rows to show at once (the list stays scrollable; typing narrows it). */
const MAX_PEOPLE_ROWS = 20;

/** Stable empty result for the closed picker, so a skipped scan can't churn identities either. */
const NO_MATCHES: readonly Person[] = [];

/** Fixed height for the results / relationship list so the picker doesn't shrink as filters change. */
export const OPTIONS_LIST_HEIGHT = 280;

/**
 * RN Web renders `TextInput` as a native `<input>`, which matches `:focus-visible`
 * even on a mouse click / autofocus — so the amber app-wide focus ring paints a
 * harsh full-width border around the field. Strip it (matching PeoplePicker /
 * GlobalSearch) and keep the input's own `borderColor` as the only chrome.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

/** The chosen family member: either a LINKED person (has `relatedPersonId`) or a free-text `name`. */
export type FamilyMemberChoice = {
  relatedPersonId?: string;
  name: string;
  relationship: RelationshipLabel;
  /**
   * Optional birthday captured DURING the add flow — set only for a free-text (unlinked) member so
   * the common "add a kid + their birthday" case is one quick step. Linked members keep writing
   * their birthday onto the linked person via the per-row affordance, so this stays undefined there.
   */
  birthday?: BirthdayValue;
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
  // The relationship label chosen for a FREE-TEXT member, held while the optional birthday step is
  // shown. Linked members submit immediately on label pick, so this only drives the unlinked flow.
  const [pendingRelationship, setPendingRelationship] = useState<RelationshipLabel | null>(null);
  const [birthdayText, setBirthdayText] = useState('');

  // Reset to the first step with an empty query every time the picker (re)opens.
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional reset on (re)open
      setQuery('');
      setWho(null);
      setPendingRelationship(null);
      setBirthdayText('');
    }
  }, [visible]);

  const trimmed = query.trim();
  const q = trimmed.toLowerCase();
  // This component stays mounted (closed) for the whole life of the person screen, and `people` is a
  // fresh array on every store bump — so scanning all of it here ran a full pass over every contact on
  // each of the two bumps a single circle pick used to fire, to fill a list nobody could see. Nothing
  // below reads `matches` while closed; the search field is `autoFocus`ed and the query reset on open,
  // so the first visible render recomputes it from scratch anyway.
  const matches = visible
    ? people
        .filter(
          (p) => !p.hidden && p.id !== excludePersonId && (q === '' || p.name.toLowerCase().includes(q)),
        )
        .slice(0, MAX_PEOPLE_ROWS)
    : NO_MATCHES;
  // Always offer the typed text as a free-text name whenever something is typed — even when an
  // existing contact shares that exact name — so a NEW namesake can still be added as a name-only
  // member. (Previously an exact-name collision suppressed this row, hiding the "Add" option.)
  const showFreeText = trimmed.length > 0;

  const reset = () => {
    setWho(null);
    setQuery('');
    setPendingRelationship(null);
    setBirthdayText('');
  };

  const cancel = () => {
    reset();
    onCancel();
  };

  const submit = (choice: FamilyMemberChoice) => {
    onSubmit(choice);
    reset();
  };

  // Advance the WHO step to the free-text option (used by the "Add …" row tap and the search
  // field's submit/Enter, so a NEW name can be added without hitting a moving popover row).
  const chooseFreeText = () => {
    if (showFreeText) setWho({ name: trimmed });
  };

  const pickRelationship = (relationship: RelationshipLabel) => {
    if (!who) return;
    // Linked members submit right away (birthday flows onto the linked person via the per-row
    // affordance). Free-text members get an optional in-flow birthday step first.
    if (who.relatedPersonId) {
      submit({ relatedPersonId: who.relatedPersonId, name: who.name, relationship });
      return;
    }
    setPendingRelationship(relationship);
  };

  // Finish a free-text add. `withBirthday` parses the typed entry (an unparseable/blank value is
  // simply dropped — the member is still added), so "Save" and "Skip" share one path.
  const finishFreeText = (withBirthday: boolean) => {
    if (!who || !pendingRelationship) return;
    const parsed = withBirthday ? parseBirthdayInput(birthdayText) : null;
    submit({ name: who.name, relationship: pendingRelationship, birthday: parsed ?? undefined });
  };

  const whoStep = (
    <>
      <Title style={styles.heading}>Add family member</Title>
      <TextInput
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={chooseFreeText}
        // Web: Enter in a single-line <input> is the reliable path to create a NEW
        // name without depending on hitting a moving popover row (see chooseFreeText).
        onKeyPress={
          Platform.OS === 'web'
            ? (event) => {
                if (event.nativeEvent.key === 'Enter') chooseFreeText();
              }
            : undefined
        }
        placeholder="Search people or type a name"
        placeholderTextColor={c.faintest}
        autoCapitalize="words"
        // Keep the browser/OS from offering autofill chrome over the popover —
        // interacting with it can miss the card and dismiss via the backdrop.
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        autoFocus
        returnKeyType="go"
        blurOnSubmit={false}
        accessibilityLabel="Search people or type a name"
        style={[styles.input, webInputNoOutline]}
      />
      <View style={styles.optionsWrap}>
        <ScrollView
          style={styles.options}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled">
          {/* Free-text create sits ABOVE link matches so a typed non-friend name is
              always the first, tappable row — not buried under a long Link list
              (and not hidden behind the soft keyboard on mobile). */}
          {showFreeText ? (
            <Pressable
              onPress={chooseFreeText}
              accessibilityRole="button"
              accessibilityLabel={`Add "${trimmed}" as a new name`}
              style={styles.option}>
              <Body style={styles.optionText} numberOfLines={1}>
                Add “{trimmed}”
              </Body>
              <Muted style={styles.optionHint}>Name only</Muted>
            </Pressable>
          ) : null}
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
        </ScrollView>
      </View>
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
      <View style={styles.optionsWrap}>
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
      </View>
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

  // Optional in-flow birthday for a FREE-TEXT member — reached after picking their relationship.
  // Keeps "add a kid + their birthday" to one quick flow without creating a full Dunbar person.
  const birthdayStep =
    who && pendingRelationship ? (
      <>
        <Title style={styles.heading} numberOfLines={1}>
          {who.name}’s birthday
        </Title>
        <Muted style={styles.subheading}>Optional — add it now or skip. Enter as M/D or M/D/Y.</Muted>
        <TextInput
          value={birthdayText}
          onChangeText={setBirthdayText}
          onSubmitEditing={() => finishFreeText(true)}
          placeholder="e.g. 3/14 or 3/14/1990"
          placeholderTextColor={c.faintest}
          keyboardType="numbers-and-punctuation"
          autoComplete="off"
          autoFocus
          accessibilityLabel="Birthday (optional)"
          style={[styles.input, webInputNoOutline]}
        />
        <Pressable
          onPress={() => finishFreeText(true)}
          accessibilityRole="button"
          accessibilityLabel="Save family member"
          style={styles.primary}>
          <Body style={styles.primaryText}>Save</Body>
        </Pressable>
        <View style={styles.footerRow}>
          <Pressable
            onPress={() => setPendingRelationship(null)}
            style={styles.cancel}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Back">
            <Body style={styles.cancelText}>Back</Body>
          </Pressable>
          <Pressable
            onPress={() => finishFreeText(false)}
            style={styles.cancel}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Skip birthday">
            <Body style={styles.cancelText}>Skip</Body>
          </Pressable>
        </View>
      </>
    ) : null;

  const body = who ? (pendingRelationship ? birthdayStep : labelStep) : whoStep;

  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={cancel} width={340} placement="below">
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <KeyboardAvoidingView style={styles.avoider} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable style={styles.backdrop} onPress={cancel}>
          <View style={styles.sheetWrap}>
            <Pressable style={styles.sheet} onPress={() => {}}>
              {body}
            </Pressable>
          </View>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // Lifts the bottom-anchored sheet above the soft keyboard so the (auto-focused) search field and
    // its options list stay visible instead of being obscured. Native-only; web uses the Popover path.
    avoider: {
      flex: 1,
    },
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
    // Outer clip box owns the fixed height. RN Web's ScrollView will otherwise grow with
    // its children (ignoring `height` alone), so a long initial people list makes the
    // popover tall and then shrinks on the first keystroke as results filter.
    optionsWrap: {
      height: OPTIONS_LIST_HEIGHT,
      overflow: 'hidden',
    },
    options: {
      height: OPTIONS_LIST_HEIGHT,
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
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 4,
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
    primary: {
      alignItems: 'center',
      paddingVertical: 12,
      marginHorizontal: 6,
      marginTop: 4,
      borderRadius: Radius.md,
      backgroundColor: c.ink,
    },
    primaryText: {
      color: c.surface,
      fontWeight: '700',
    },
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
  });
