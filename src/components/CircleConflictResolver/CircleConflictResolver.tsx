import { useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleMap, useColors, useThemedStyles } from '@/hooks/use-theme';
import { CIRCLE_RESOLUTION_ALL, type CircleConflict, type CircleResolution, type SyncSide } from '@/lib/db-merge';

/**
 * The ONLY thing "Sync devices" ever asks the user about: for each person who sits in a DIFFERENT
 * circle on the two devices, pick which device's circle to keep. Everything else in the union merges
 * silently, so this screen shows only `conflicts` (never the whole address book).
 *
 * Cross-platform by construction — it uses the shared Button/Text/Card primitives, so it renders as a
 * native list on the phone and inside the desktop app view (web) alike. Callers that want the desktop
 * web-overlay chrome (Dialog/SidePanel) wrap this body in that primitive behind a `Platform.OS==='web'`
 * guard; the resolution logic is identical either way.
 */
export function CircleConflictResolver({
  conflicts,
  onResolve,
  onCancel,
}: {
  conflicts: CircleConflict[];
  /** Called with one chosen side per conflict key once every conflict has a choice. */
  onResolve: (resolution: CircleResolution) => void;
  onCancel?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const circleMap = useCircleMap();
  const labelFor = (key: CircleKey): string => circleMap[key]?.label ?? key;

  // Seed each conflict with its suggested side (a lone-locked side) when present, else leave it
  // unchosen so the user must decide. Both-locked / neither-locked start unchosen.
  const [choices, setChoices] = useState<Record<string, SyncSide | undefined>>(() =>
    Object.fromEntries(conflicts.map((c) => [c.key, c.suggested ?? undefined])),
  );
  // A GLOBAL "use this device's grouping" preference, set by the bulk buttons. Unlike per-person picks
  // (which only cover the conflicts SHOWN here), this also wins for people who were auto-resolved to the
  // OTHER device because it had them pinned — so "Use for all → This device" truly means every person.
  const [globalSide, setGlobalSide] = useState<SyncSide | null>(null);

  const allChosen = useMemo(
    () => conflicts.every((c) => choices[c.key] === 'local' || choices[c.key] === 'remote'),
    [conflicts, choices],
  );

  const pick = (key: string, side: SyncSide) => setChoices((prev) => ({ ...prev, [key]: side }));
  const pickAll = (side: SyncSide) => {
    setChoices(Object.fromEntries(conflicts.map((c) => [c.key, side])));
    setGlobalSide(side);
  };

  // `onResolve` now advances optimistically and applies the union asynchronously (after paint), so a
  // fast second tap could fire it twice before this screen unmounts. Latch on the first submit so the
  // union is only ever handed off once; also drives the button's disabled/busy state.
  const submitting = useRef(false);
  const [submitted, setSubmitted] = useState(false);

  const submit = () => {
    if (!allChosen || submitting.current) return;
    submitting.current = true;
    setSubmitted(true);
    // Emit the per-person picks PLUS the global default (when the user chose "for all"). A per-person
    // pick still beats the global default in the merge, so mixing (bulk, then tweak one) works.
    const resolution: CircleResolution = { ...(choices as CircleResolution) };
    if (globalSide) resolution[CIRCLE_RESOLUTION_ALL] = globalSide;
    onResolve(resolution);
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Eyebrow>Pair devices</Eyebrow>
        <Title style={styles.headline}>
          {conflicts.length === 1
            ? 'One person is in different circles'
            : `${conflicts.length} people are in different circles`}
        </Title>
        <Muted style={styles.sub}>
          Pick which device&apos;s circle to keep for each. Everything else was merged automatically.
        </Muted>
      </View>

      {/* The label carries the "for all" scope so the buttons can stay short enough to fit the
          half-width pills on one line; each accessibilityLabel repeats the scope for anyone who
          lands on a button without having heard the label. */}
      <View style={styles.bulk}>
        <Eyebrow>Use for all</Eyebrow>
        <View style={styles.bulkRow}>
          <Pressable
            onPress={() => pickAll('local')}
            accessibilityRole="button"
            accessibilityLabel="Use this device for everyone"
            style={styles.bulkBtn}>
            <Body style={styles.bulkText}>This device</Body>
          </Pressable>
          <Pressable
            onPress={() => pickAll('remote')}
            accessibilityRole="button"
            accessibilityLabel="Use your other device for everyone"
            style={styles.bulkBtn}>
            <Body style={styles.bulkText}>Other device</Body>
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {conflicts.map((c) => {
          const chosen = choices[c.key];
          return (
            <View key={c.key} style={styles.row}>
              <Title style={styles.name}>{c.name}</Title>
              <View style={styles.options}>
                <SideOption
                  label="This device"
                  circleLabel={labelFor(c.localCircle)}
                  locked={c.locked === 'local' || c.locked === 'both'}
                  selected={chosen === 'local'}
                  onPress={() => pick(c.key, 'local')}
                />
                <SideOption
                  label="Your other device"
                  circleLabel={labelFor(c.remoteCircle)}
                  locked={c.locked === 'remote' || c.locked === 'both'}
                  selected={chosen === 'remote'}
                  onPress={() => pick(c.key, 'remote')}
                />
              </View>
            </View>
          );
        })}
      </ScrollView>

      <View style={styles.actions}>
        <Button label="Keep these choices" onPress={submit} disabled={!allChosen || submitted} />
        {onCancel ? <Button label="Cancel" variant="ghost" onPress={onCancel} /> : null}
      </View>
    </View>
  );
}

/** One selectable side (device) for a person, showing its circle and any pin badge. */
function SideOption({
  label,
  circleLabel,
  locked,
  selected,
  onPress,
}: {
  label: string;
  circleLabel: string;
  locked: boolean;
  selected: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      // Fire on click reliably on web too — this uses a native Pressable, so the web build maps it
      // to a DOM button and a plain click selects it.
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${label}: ${circleLabel}${locked ? ', pinned' : ''}`}
      style={[styles.option, selected && { borderColor: c.accent, backgroundColor: c.accentWash }]}>
      <Muted style={styles.optionSide}>{label}</Muted>
      <Title style={[styles.optionCircle, selected && { color: c.accent }]}>{circleLabel}</Title>
      {locked ? <Muted style={styles.pinned}>Pinned</Muted> : null}
    </Pressable>
  );
}

// Web gets a touch more horizontal breathing room in the option row; native stays compact.
const isWeb = Platform.OS === 'web';

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      gap: Spacing.md,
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
    // Keeps the label tight to its buttons (6pt) while the rule + the root's 12pt gap hold the whole
    // group away from the per-person cards below, so the pills never read as another person's row.
    bulk: {
      gap: 6,
      paddingBottom: Spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    bulkRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    bulkBtn: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 8,
      paddingHorizontal: Spacing.sm,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    bulkText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.muted,
    },
    list: {
      flexGrow: 0,
      flexShrink: 1,
    },
    listContent: {
      gap: Spacing.sm,
      paddingBottom: Spacing.sm,
    },
    row: {
      gap: 8,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    name: {
      fontSize: 15,
    },
    options: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    option: {
      flex: 1,
      gap: 2,
      paddingVertical: 10,
      paddingHorizontal: isWeb ? 14 : 10,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.bg,
    },
    optionSide: {
      fontSize: 11,
    },
    optionCircle: {
      fontSize: 14,
    },
    pinned: {
      fontSize: 10,
      color: c.faintest,
    },
    actions: {
      gap: Spacing.sm,
    },
  });
