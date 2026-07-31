import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Body, Display, DisplayEm, Eyebrow } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * Post-merge SUMMARY shown as the FIRST step of "Sync devices", before the circle-conflict resolver.
 * It tells the user what the (already-computed) union will do — how many NEW people came from the
 * other device, and that existing contacts were merged/enriched without duplicates — then advances:
 *   - to the conflict resolver when there are circle choices to make (`primaryLabel` = "Review circle
 *     choices", forward arrow), or
 *   - straight to finalizing when there are none (`primaryLabel` = "Done").
 *
 * Purely presentational + cross-platform (shared Button/Text primitives), so the phone route
 * (`app/import.tsx`) and the desktop app-view bridge can both gate the resolver behind it.
 */
export function SyncSummary({
  imported,
  enriched = 0,
  primaryLabel,
  onPrimary,
  trailingArrow = false,
}: {
  /** NEW people added from the other device (remote-only). `MergeStats.peopleImported`. */
  imported: number;
  /** Existing people that both devices had and were merged/enriched. `MergeStats.peopleDeduped`. */
  enriched?: number;
  /** Primary button copy — e.g. "Review circle choices" (conflicts) or "Done" (none). */
  primaryLabel: string;
  onPrimary: () => void;
  /** Show the decorative forward arrow on the button (used when it advances to another step). */
  trailingArrow?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const none = imported <= 0;
  const enrichedNote =
    enriched > 0
      ? ` ${enriched} existing ${enriched === 1 ? 'contact was' : 'contacts were'} merged and enriched — no duplicates.`
      : '';

  return (
    <View style={styles.root}>
      <View style={styles.top}>
        <View style={styles.copy}>
          <View style={[styles.badge, { backgroundColor: c.sage }]}>
            <Display style={styles.badgeMark}>✓</Display>
          </View>
          <Eyebrow>Pair devices</Eyebrow>
          {none ? (
            <Display style={styles.headline}>Everything&apos;s up to date</Display>
          ) : (
            <Display style={styles.headline}>
              <DisplayEm>{imported}</DisplayEm> new {imported === 1 ? 'person' : 'people'} imported
            </Display>
          )}
          <Body style={styles.body}>
            {none
              ? enriched > 0
                ? `No new people — your devices are already in sync.${enrichedNote}`
                : 'No new people — your devices are already in sync.'
              : `Added from your other device and merged into your circles.${enrichedNote || ' Existing contacts were merged without duplicates.'}`}
          </Body>
        </View>
      </View>

      <Button label={primaryLabel} onPress={onPrimary} trailingArrow={trailingArrow} />
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      justifyContent: 'space-between',
      gap: Spacing.xl,
    },
    top: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.xl,
    },
    copy: {
      alignItems: 'center',
      gap: Spacing.sm,
    },
    badge: {
      width: 76,
      height: 76,
      borderRadius: 38,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeMark: {
      color: c.white,
      fontSize: 38,
      lineHeight: 44,
    },
    headline: {
      textAlign: 'center',
      fontSize: 30,
      lineHeight: 36,
    },
    body: {
      textAlign: 'center',
      paddingHorizontal: Spacing.md,
    },
  });
