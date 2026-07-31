import { ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import type { CircleRow } from '@/data/schema';
import type { SyncSide } from '@/lib/db-merge';

/**
 * The UPFRONT circle-structure decision, shown BEFORE the per-person conflict list whenever the two
 * devices group some people into different circles. It promotes what used to be a buried per-conflict
 * escape hatch ("Use this device for all") into a first-class, always-shown choice:
 *
 *   - "Keep this phone's grouping"       → this device wins every disputed assignment,
 *   - "Keep your other device's grouping" → your other device wins every disputed assignment,
 *   - "Decide per person"                 → fall through to {@link CircleConflictResolver}.
 *
 * Crucially NON-DESTRUCTIVE: the merge keeps the UNION of both devices' circle DEFINITIONS regardless
 * of the choice (circles unique to either device always survive) — only each person's *assignment*
 * differs. The copy says so, because "keep X's grouping" would otherwise imply the other side's
 * circles get deleted. To make the decision informed rather than blind we show BOTH devices' circle
 * sets side by side and how many people the choice actually affects.
 *
 * Purely presentational + cross-platform (shared Button/Text primitives), so the phone route and the
 * desktop app-view can both render it. Choosing a device skips the per-person list entirely.
 */
export function CircleStructureChoice({
  localCircles,
  remoteCircles,
  affected,
  onChoose,
  onDecidePerPerson,
  onCancel,
}: {
  /** Circle definitions on THIS device (the phone). */
  localCircles: CircleRow[];
  /** Circle definitions on the OTHER device. */
  remoteCircles: CircleRow[];
  /** How many people sit in different circles across the two devices (the choice's blast radius). */
  affected: number;
  /** Apply a whole-device grouping: `local` = this phone wins, `remote` = the other device wins. */
  onChoose: (side: SyncSide) => void;
  /** Fall through to the per-person resolver instead of a blanket choice. */
  onDecidePerPerson: () => void;
  onCancel?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);

  const byPosition = (rows: CircleRow[]): CircleRow[] => [...rows].sort((a, b) => a.position - b.position);
  const localSorted = byPosition(localCircles);
  const remoteSorted = byPosition(remoteCircles);
  const affectedText = `${affected} ${affected === 1 ? 'person is' : 'people are'} in different circles across your devices`;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Eyebrow>Pair devices</Eyebrow>
        <Title style={styles.headline}>Which circle grouping?</Title>
        <Muted style={styles.sub}>
          Every circle from both devices is kept — nothing is deleted. Pick which device decides where
          people go when they are grouped differently.
        </Muted>
      </View>

      <View style={styles.compare}>
        <CircleColumn title="This phone" circles={localSorted} />
        <CircleColumn title="Your other device" circles={remoteSorted} />
      </View>

      <Body style={styles.affected}>{`${affectedText}.`}</Body>

      <View style={styles.actions}>
        <Button label="Keep this phone's grouping" onPress={() => onChoose('local')} />
        <Button
          label="Keep your other device's grouping"
          variant="outline"
          onPress={() => onChoose('remote')}
        />
        <Button label="Decide per person" variant="ghost" trailingArrow onPress={onDecidePerPerson} />
        {onCancel ? <Button label="Cancel" variant="ghost" onPress={onCancel} /> : null}
      </View>
    </View>
  );
}

/** One device's circle set: a labelled, count-bearing column so the two sides can be compared. */
function CircleColumn({ title, circles }: { title: string; circles: CircleRow[] }) {
  const styles = useThemedStyles(makeStyles);
  const names = circles.map((circ) => circ.label).join(', ');
  return (
    <View
      style={styles.column}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${title}: ${circles.length} circles${names ? ` — ${names}` : ''}`}>
      <Muted style={styles.columnTitle}>{`${title} · ${circles.length}`}</Muted>
      <ScrollView style={styles.columnList} contentContainerStyle={styles.columnListContent}>
        {circles.map((circ) => (
          <Body key={circ.key} style={styles.circleLabel} numberOfLines={1}>
            {circ.label}
          </Body>
        ))}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      gap: Spacing.lg,
    },
    header: {
      gap: 4,
    },
    headline: {
      fontSize: 20,
    },
    sub: {
      fontSize: 13,
    },
    compare: {
      flexDirection: 'row',
      gap: Spacing.sm,
      flexShrink: 1,
    },
    column: {
      flex: 1,
      gap: Spacing.sm,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    columnTitle: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.muted,
    },
    columnList: {
      flexGrow: 0,
      maxHeight: 200,
    },
    columnListContent: {
      gap: 6,
    },
    circleLabel: {
      fontSize: 14,
    },
    affected: {
      fontSize: 13,
      textAlign: 'center',
    },
    actions: {
      gap: Spacing.sm,
    },
  });
