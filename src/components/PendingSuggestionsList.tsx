import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useAllInfoSuggestions } from '@/hooks/use-info-suggestions';
import { useDisplayName } from '@/hooks/use-name-order';
import { useThemedStyles } from '@/hooks/use-theme';
import { groupSuggestionsByPerson, suggestionRowLabel } from '@/lib/suggestion-summary';

/**
 * The Assistant-surface review list of PENDING FM "suggested updates", one row per
 * friend (avatar + name + the field(s) proposed). Sourced entirely from the
 * `use-info-suggestions` store, so it stays in lockstep with the persistent toast
 * and the friend-card section — accepting/rejecting anywhere removes the row here.
 *
 * Tapping a row opens that friend's detail card (the existing `/person/[id]`
 * drawer, which renders the `SuggestedUpdates` section for per-field Accept/Reject)
 * — no new drawer is invented. Renders NOTHING when there are no pending
 * suggestions, so the host screen looks exactly as it does today when idle.
 */
export function PendingSuggestionsList() {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const suggestions = useAllInfoSuggestions();
  const people = usePeople();

  const groups = useMemo(() => groupSuggestionsByPerson(suggestions), [suggestions]);
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);

  if (groups.length === 0) return null;

  return (
    <View style={styles.section}>
      <Eyebrow style={styles.heading}>Suggested updates</Eyebrow>
      <Card padded={false} style={styles.card}>
        {groups.map((group, i) => {
          const person = peopleById.get(group.personId);
          const name = person ? displayName(person.name) : 'A friend';
          return (
            <Pressable
              key={group.personId}
              onPress={() => router.push(`/person/${group.personId}`)}
              accessibilityRole="button"
              accessibilityLabel={`Review suggested updates for ${name}`}
              style={[styles.row, i > 0 && styles.divider]}>
              <Avatar
                id={group.personId}
                initials={person?.initials ?? '?'}
                photoUri={person?.photoUri}
                size={38}
              />
              <View style={styles.rowText}>
                <Body style={styles.name} numberOfLines={1}>
                  {name}
                </Body>
                <Muted style={styles.fields} numberOfLines={1}>
                  {suggestionRowLabel(group.items)}
                </Muted>
              </View>
              <Body style={styles.chevron}>›</Body>
            </Pressable>
          );
        })}
      </Card>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    section: {
      gap: 10,
      marginTop: Spacing.lg,
    },
    heading: {
      color: c.accent,
    },
    card: {
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: c.accentSoft,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    divider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14.5,
      fontWeight: '600',
      color: c.ink,
    },
    fields: {
      fontSize: 12.5,
    },
    chevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
  });
