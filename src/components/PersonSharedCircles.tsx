import { Pressable, StyleSheet, View } from 'react-native';

import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { usePersonSharedCircles } from '@/hooks/use-person-shared-circles';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** the person whose shared-circle memberships these chips toggle */
  personId: string;
  /** display name, for accessible chip labels ("Share Jane with Book club") */
  personName: string;
};

/**
 * The person profile's "Shared circles" section: a toggle chip per shared
 * circle this device belongs to, checked when the local user is currently
 * sharing THIS person into that circle. Tapping a chip links/unlinks the person
 * (Case B — a friend can belong to several shared circles at once, independent
 * of their single personal circle). Renders nothing when the device belongs to
 * no shared circles (nothing to link to) or when there is no database.
 */
export function PersonSharedCircles({ personId, personName }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const { links, toggle } = usePersonSharedCircles(personId);

  if (links.length === 0) return null;

  const memberCount = links.filter((l) => l.isMember).length;

  return (
    <>
      <Eyebrow style={styles.sectionLabel}>Shared circles</Eyebrow>
      <View
        style={styles.card}
        accessibilityLabel={
          memberCount > 0
            ? `${personName} is in ${memberCount} shared ${memberCount === 1 ? 'circle' : 'circles'}`
            : `${personName} is in no shared circles`
        }>
        <Muted style={styles.hint}>Tap a circle to share {personName} with its members.</Muted>
        <View style={styles.chips}>
          {links.map((link) => {
            const selected = link.isMember;
            return (
              <Pressable
                key={link.sharedCircleId}
                onPress={() => toggle(link.sharedCircleId, !selected)}
                hitSlop={4}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={
                  selected
                    ? `Sharing ${personName} with ${link.name}. Tap to stop.`
                    : `Tap to share ${personName} with ${link.name}.`
                }
                style={[styles.chip, selected ? styles.chipOn : styles.chipOff]}>
                {selected ? (
                  <Body style={[styles.check, { color: c.white }]}>✓</Body>
                ) : (
                  <View style={styles.link} />
                )}
                <Body style={[styles.chipLabel, selected && styles.chipLabelOn]} numberOfLines={1}>
                  {link.name}
                </Body>
              </Pressable>
            );
          })}
        </View>
      </View>
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    sectionLabel: {
      marginTop: Spacing.xl,
      marginBottom: 10,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: Radius.xl,
      borderWidth: 1,
      borderColor: c.border,
      padding: 15,
      gap: 12,
    },
    hint: {
      fontSize: 12.5,
      color: c.faint,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: Radius.pill,
      borderWidth: 1,
    },
    chipOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    chipOff: {
      backgroundColor: c.surface,
      borderColor: c.borderStrong,
    },
    check: {
      fontSize: 12,
      fontWeight: '700',
    },
    // Small hollow dot standing in for a "not linked" glyph, so an unselected
    // chip keeps the same left-gutter width as a selected (✓) one.
    link: {
      width: 8,
      height: 8,
      borderRadius: 4,
      borderWidth: 1.5,
      borderColor: c.faint,
    },
    chipLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    chipLabelOn: {
      color: c.white,
    },
  });
