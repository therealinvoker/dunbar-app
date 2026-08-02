import { Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { applyInfoAnswerToPerson, applyInfoRequestAnswerByToken } from '@/data/repository';
import type { BirthdayValue, InfoAnswers, InfoField, Person } from '@/data/types';
import {
  type InfoSuggestion,
  removeInfoSuggestion,
  useInfoSuggestionsForPerson,
} from '@/hooks/use-info-suggestions';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useThemedStyles } from '@/hooks/use-theme';
import { formatBirthday } from '@/lib/birthday-input';
import { formatPhonePretty } from '@/lib/format';
import { FIELD_CHIP_LABELS, INFO_FIELD_ORDER } from '@/lib/info-request';

/**
 * "Suggested updates" — the TEXT-BACK review surface on a friend's card. When the
 * desktop sweep has an LLM extract proposed field updates from that friend's
 * freeform reply (delivered via `DesktopInfoSuggestionsBridge` into
 * `use-info-suggestions`), this section lists each proposed field as
 * old → new with per-field **Accept** / **Reject**.
 *
 * - **Accept** applies THAT field through the real, non-destructive repository
 *   seam (`applyInfoRequestAnswerByToken` → `infoAnswerUpdates`, honoring the D7
 *   manual-edit protection) — never auto-applied.
 * - **Reject** discards the suggestion (client-side only); the underlying info
 *   request stays open so the link/form path is unaffected.
 *
 * Renders nothing when the friend has no pending suggestions, so it can sit
 * unconditionally at the top of the card.
 */

/** PURE: the friend's CURRENT value for a field, formatted for display (empty → "Not set"). */
export function currentFieldDisplay(person: Person, field: InfoField): string {
  switch (field) {
    case 'email':
      return person.email?.trim() || 'Not set';
    case 'phone':
      return person.phone?.trim() ? formatPhonePretty(person.phone) : 'Not set';
    case 'mailing_address':
      return person.mailingAddress?.trim() || 'Not set';
    case 'birthday':
      return formatBirthday(person.birthday) || 'Not set';
  }
}

/** PURE: a proposed value, formatted for display. Birthday arrives as `{month,day,year?}`. */
export function proposedFieldDisplay(field: InfoField, value: unknown): string {
  if (value == null) return '';
  if (field === 'birthday') {
    return typeof value === 'object' ? formatBirthday(value as BirthdayValue) : String(value);
  }
  if (field === 'phone') return formatPhonePretty(String(value));
  return String(value);
}

/**
 * Group a person's suggestions by their originating request token, in canonical field order. A
 * token-less (vCard) suggestion has no token, so it collapses into a single `''`-keyed group.
 */
function groupByToken(
  suggestions: InfoSuggestion[],
): { token: string; excerpt: string; items: InfoSuggestion[] }[] {
  const groups = new Map<string, { token: string; excerpt: string; items: InfoSuggestion[] }>();
  for (const s of suggestions) {
    const key = s.token ?? '';
    const group = groups.get(key) ?? { token: key, excerpt: s.replyExcerpt, items: [] };
    group.items.push(s);
    if (!group.excerpt && s.replyExcerpt) group.excerpt = s.replyExcerpt;
    groups.set(key, group);
  }
  const orderOf = (f: InfoField) => INFO_FIELD_ORDER.indexOf(f);
  return [...groups.values()].map((g) => ({
    ...g,
    items: [...g.items].sort((a, b) => orderOf(a.field) - orderOf(b.field)),
  }));
}

export function SuggestedUpdates({ person }: { person: Person }) {
  const styles = useThemedStyles(makeStyles);
  const suggestions = useInfoSuggestionsForPerson(person.id);
  if (suggestions.length === 0) return null;

  const groups = groupByToken(suggestions);

  const accept = async (s: InfoSuggestion) => {
    const answers = { [s.field]: s.value } as InfoAnswers;
    // Apply through the request TOKEN seam when this proposal answers a pending request (text-back), or
    // the person-scoped seam when it's an unsolicited shared card (vCard, no token). Both land through
    // the SAME non-destructive `infoAnswerUpdates` with D7 manual-edit protection.
    if (s.token) await applyInfoRequestAnswerByToken(s.token, answers);
    else await applyInfoAnswerToPerson(s.personId, answers);
    removeInfoSuggestion(s.personId, s.token, s.field);
    showSuccessToast(`${FIELD_CHIP_LABELS[s.field]} updated`);
  };

  const reject = (s: InfoSuggestion) => {
    removeInfoSuggestion(s.personId, s.token, s.field);
  };

  return (
    <Card style={styles.card}>
      <Eyebrow style={styles.heading}>Suggested updates</Eyebrow>
      {groups.map((group) => (
        <View key={group.token || 'vcard'} style={styles.group}>
          {group.excerpt ? (
            <Muted style={styles.excerpt} numberOfLines={3}>
              “{group.excerpt}”
            </Muted>
          ) : null}
          {group.items.map((s) => {
            const label = FIELD_CHIP_LABELS[s.field];
            return (
              <View key={s.field} style={styles.row}>
                <Body style={styles.fieldLabel}>{label}</Body>
                <View style={styles.values}>
                  <Muted style={styles.oldValue} numberOfLines={2}>
                    {currentFieldDisplay(person, s.field)}
                  </Muted>
                  <Body style={styles.arrow}>→</Body>
                  <Body style={styles.newValue} numberOfLines={2}>
                    {proposedFieldDisplay(s.field, s.value)}
                  </Body>
                </View>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Accept ${label}`}
                    onPress={() => void accept(s)}
                    style={[styles.actionBtn, styles.acceptBtn]}>
                    <Body style={styles.acceptText}>Accept</Body>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Reject ${label}`}
                    onPress={() => reject(s)}
                    style={[styles.actionBtn, styles.rejectBtn]}>
                    <Body style={styles.rejectText}>Reject</Body>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      ))}
    </Card>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      gap: Spacing.md,
      // Amber "attention" border (the app-wide amber focus-ring hue) so the
      // Suggested-updates card draws the eye. Width/radius unchanged.
      borderWidth: 1,
      borderColor: c.amber,
    },
    heading: {
      color: c.accent,
    },
    group: {
      gap: Spacing.sm,
    },
    excerpt: {
      fontStyle: 'italic',
      fontSize: 13,
    },
    row: {
      gap: 6,
      paddingVertical: Spacing.sm,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    fieldLabel: {
      fontWeight: '700',
      fontSize: 13,
    },
    values: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    oldValue: {
      flexShrink: 1,
      textDecorationLine: 'line-through',
    },
    arrow: {
      color: c.faint,
    },
    newValue: {
      flexShrink: 1,
      fontWeight: '600',
      color: c.ink,
    },
    actions: {
      flexDirection: 'row',
      gap: Spacing.sm,
      marginTop: 4,
    },
    actionBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 9,
      borderRadius: Radius.md,
    },
    acceptBtn: {
      backgroundColor: c.accent,
    },
    acceptText: {
      color: c.white,
      fontSize: 13,
      fontWeight: '700',
    },
    rejectBtn: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    rejectText: {
      color: c.ink,
      fontSize: 13,
      fontWeight: '600',
    },
  });
