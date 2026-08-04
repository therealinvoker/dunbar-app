import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted } from '@/components/Text';
import { lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import type { InfoField, Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { FIELD_CHIP_LABELS, hasInfoField, INFO_FIELD_ORDER } from '@/lib/info-request';

/** Per-field coverage tally across the user's friends. */
export type FieldCoverage = {
  field: InfoField;
  label: string;
  /** Friends we already have this field for. */
  present: number;
  /** Friends still missing this field. */
  missing: number;
  /** Total friends considered. */
  total: number;
  /** % of friends we have this field for, 0..100 (rounded). */
  pct: number;
};

/**
 * PURE: fold the friend list into one coverage row per requestable field
 * (Birthday / Email / Phone / Mailing address), counting how many friends we
 * already have each field for versus how many are still missing it. Rows are
 * returned MOST-MISSING FIRST so the card leads with the biggest gap, with a
 * stable tie-break on the canonical field order. An empty list yields four
 * all-zero rows (0% present, 0 missing), so the caller can treat "no friends"
 * the same as "nothing missing".
 */
export function computeFieldCoverage(people: Person[]): FieldCoverage[] {
  const total = people.length;
  const rows: FieldCoverage[] = INFO_FIELD_ORDER.map((field) => {
    const present = people.reduce((n, p) => n + (hasInfoField(p, field) ? 1 : 0), 0);
    const missing = total - present;
    const pct = total > 0 ? Math.round((present / total) * 100) : 0;
    return { field, label: FIELD_CHIP_LABELS[field], present, missing, total, pct };
  });
  return rows.sort(
    (a, b) =>
      b.missing - a.missing || INFO_FIELD_ORDER.indexOf(a.field) - INFO_FIELD_ORDER.indexOf(b.field),
  );
}

type Props = {
  /** The reactive people list (see `usePeople`); folded into per-field coverage here. */
  people: Person[];
};

/**
 * Insights "Fill in the gaps": an Assistant-promotion card that sits beside the
 * "Where your people come from" Venn. It surfaces, per requestable field, how
 * many friends are still missing that detail as a horizontal coverage bar
 * (most-missing first), and a form-fit ✦ Assistant CTA that launches the SAME
 * bulk request-info flow the rest of the app uses (via `useAssistant`), seeded
 * with the fields that have gaps. When every field is complete for everyone (or
 * there are no friends yet) it shows a small celebratory line instead of empty
 * bars. The pure per-field math lives in `computeFieldCoverage` above.
 */
export function CoverageByField({ people }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  // Same Assistant launcher every info-request entry point uses; the returned
  // `dialog` renders the first-run intro + name gates before `/request-info`.
  const { startAssistant, dialog: assistantDialog } = useAssistant();

  const coverage = useMemo(() => computeFieldCoverage(people), [people]);

  // The fields with at least one friend missing them — most-missing first, so
  // the request pre-selects the biggest gaps. Empty ⇒ nothing to ask for.
  const missingFields = useMemo(
    () => coverage.filter((row) => row.missing > 0).map((row) => row.field),
    [coverage],
  );

  const allCaughtUp = people.length === 0 || missingFields.length === 0;

  return (
    <Card style={[styles.card, !isDark && styles.cardLight]}>
      <Eyebrow>Fill in the gaps</Eyebrow>

      {allCaughtUp ? (
        <Muted style={styles.caughtUp}>You&apos;re all caught up — Dunbar has every detail.</Muted>
      ) : (
        <>
          <View style={styles.bars}>
            {coverage.map((row) => (
              <View
                key={row.field}
                style={styles.barRow}
                accessibilityLabel={`${row.label}: ${row.present} of ${row.total} friends on file, ${row.missing} missing`}>
                <View style={styles.barHeader}>
                  <Body style={styles.barLabel} numberOfLines={1}>
                    {row.label}
                  </Body>
                  <Muted style={styles.barMissing}>{row.missing} missing</Muted>
                </View>
                <View style={styles.track}>
                  <View style={[styles.fill, { width: `${row.pct}%`, backgroundColor: c.accent }]} />
                </View>
              </View>
            ))}
          </View>

          <Pressable
            onPress={() => startAssistant({ presetFields: missingFields })}
            accessibilityRole="button"
            accessibilityLabel="Ask friends to fill in the missing details with the assistant"
            style={styles.assistantCta}>
            <Body style={styles.assistantCtaText}>✦ Ask friends to fill the gaps</Body>
          </Pressable>
        </>
      )}

      {assistantDialog}
    </Card>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      gap: Spacing.md,
    },
    // Light-only lift so the card separates from the Insights background; shared
    // with every other tab surface. Dark mode is left flat/untouched.
    cardLight: lightCardLift(c),
    caughtUp: {
      marginTop: 2,
      fontSize: 13,
      lineHeight: 19,
    },
    bars: {
      gap: Spacing.md,
    },
    barRow: {
      gap: 6,
    },
    barHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    barLabel: {
      flex: 1,
      fontSize: 13.5,
      color: c.ink,
      fontWeight: '600',
    },
    barMissing: {
      fontSize: 12,
    },
    track: {
      height: 8,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: Radius.pill,
    },
    assistantCta: {
      // Form-fit: size to the label instead of spanning the card (mirrors the
      // other content-width Assistant CTAs, e.g. UpcomingBirthdays).
      alignSelf: 'flex-start',
      alignItems: 'center',
      marginTop: 2,
      paddingVertical: 11,
      paddingHorizontal: Spacing.lg,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    assistantCtaText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.accent,
    },
  });
