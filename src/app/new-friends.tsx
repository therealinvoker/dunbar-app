import { useRouter } from 'expo-router';
import { memo, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import {
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { setCircle } from '@/data/repository';
import type { Person } from '@/data/types';
import { useNewPeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleMap, useCircles, useThemedStyles } from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { formatPhonePretty } from '@/lib/format';

const MAX_VISIBLE = 50;
const UNDO_MS = 5000;

export default function NewPeople() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const people = useNewPeople();

  const [undo, setUndo] = useState<{ person: Person; circle: CircleKey } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visible = useMemo(() => people.slice(0, MAX_VISIBLE), [people]);
  const overflow = people.length - visible.length;

  const assign = (person: Person, circle: CircleKey) => {
    void setCircle(person.id, circle);
    setUndo({ person, circle });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };

  const handleUndo = () => {
    // Return them to the intake ("New") circle they were triaged from, so Undo
    // restores the exact pre-assignment state (this list reads 'new').
    if (undo) void setCircle(undo.person.id, INTAKE_CIRCLE_KEY);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
  };

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Your network</Eyebrow>
        <Display style={styles.headline}>
          {people.length === 0 ? (
            <>
              No one left to <DisplayEm>sort</DisplayEm>.
            </>
          ) : (
            <>
              {people.length} {people.length === 1 ? 'person' : 'people'} to{' '}
              <DisplayEm>sort</DisplayEm>.
            </>
          )}
        </Display>
        <Muted style={styles.subhead}>
          New people we found, ranked by how close you seem. Drop each into a circle —
          or leave them here for later.
        </Muted>

        {people.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Muted style={styles.emptyText}>
              Everyone you&apos;ve imported is sorted. We&apos;ll surface new people here
              as they turn up.
            </Muted>
          </Card>
        ) : (
          <View style={styles.cards}>
            {visible.map((p) => (
              <NewPersonCard
                key={p.id}
                person={p}
                onAssign={assign}
                onOpen={() => router.push(`/person/${p.id}`)}
              />
            ))}
            {overflow > 0 ? (
              <Muted style={styles.overflow}>
                +{overflow} more — sort some above to see the rest
              </Muted>
            ) : null}
          </View>
        )}
      </Screen>

      {undo ? (
        <View style={styles.snackbar}>
          <Body style={styles.snackbarText} numberOfLines={1}>
            Added {displayName(undo.person.name)} to{' '}
            {circleMap[undo.circle]?.label ?? undo.circle}
          </Body>
          <Pressable
            onPress={handleUndo}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Undo">
            <Body style={styles.snackbarAction}>Undo</Body>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="New people">
        {content}
      </SidePanel>
    );
  }

  return content;
}

type CardProps = {
  person: Person;
  onAssign: (person: Person, circle: CircleKey) => void;
  onOpen: () => void;
};

const NewPersonCard = memo(function NewPersonCard({ person, onAssign, onOpen }: CardProps) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  // Quick-assignable rings — every circle but the unsorted terminal (Network)
  // and the intake ("New") circle itself (this list already IS 'new', so
  // assigning must file them into a real ring and drop them from the list).
  const rings = useCircles().filter(
    (cir) => !cir.isTerminal && cir.key !== INTAKE_CIRCLE_KEY,
  );
  const detail =
    person.email || (person.phone ? formatPhonePretty(person.phone) : '') || person.channelLabel;

  return (
    <Card style={styles.row}>
      <Pressable
        style={styles.headerRow}
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`Open ${displayName(person.name)}`}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={38} />
        <View style={styles.headerText}>
          <Title style={styles.name}>{displayName(person.name)}</Title>
          {detail ? (
            <Muted style={styles.meta} numberOfLines={1}>
              {detail}
            </Muted>
          ) : null}
        </View>
      </Pressable>
      <Muted style={styles.addLabel}>Add to a circle</Muted>
      <View style={styles.circlePicker}>
        {rings.map((cir) => (
          <Pressable
            key={cir.key}
            onPress={() => onAssign(person, cir.key)}
            style={styles.circleBtn}
            accessibilityRole="button"
            accessibilityLabel={`Add ${displayName(person.name)} to ${cir.shortLabel}`}>
            <Body numberOfLines={1} style={styles.circleBtnText}>
              {cir.shortLabel}
            </Body>
          </Pressable>
        ))}
      </View>
    </Card>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    emptyCard: {
      marginTop: Spacing.sm,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    cards: {
      gap: 12,
    },
    overflow: {
      textAlign: 'center',
      marginTop: Spacing.sm,
      fontSize: 12.5,
    },
    row: {
      gap: 12,
      paddingVertical: 13,
      paddingHorizontal: 13,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    headerText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    meta: {
      fontSize: 12,
    },
    addLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: c.faintest,
    },
    circlePicker: {
      flexDirection: 'row',
      gap: 6,
    },
    circleBtn: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 8,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    circleBtnText: {
      fontSize: 10.5,
      fontWeight: '600',
      color: c.ink,
    },
    snackbar: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      bottom: 40,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    snackbarText: {
      flex: 1,
      color: c.bg,
      fontSize: 13.5,
    },
    snackbarAction: {
      color: c.accentSoft,
      fontSize: 14,
      fontWeight: '700',
    },
  });
