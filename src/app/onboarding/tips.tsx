import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { captureEvent } from '@/lib/analytics';

/** The four relationship signals Dunbar cross-references. */
type Signal = { key: string; label: string; glyph: string; color: string };

// Reuse the connections page's service badges verbatim so the two screens read
// as one system: same glyph + same fill (see the MAIL/CALENDAR/SOCIAL groups in
// `connect.tsx`). Mail → '✉' #B5635A, Calendar → 'Cal' #7C8B6B, and the
// "Messaging and Social" group → '@' #E1306C. Connect folds Messages into that
// social group, so it has no standalone Messages badge; we add one in connect's
// own text-label vocabulary ('Cal'/'XLS'-style abbreviation) — 'Msg' on a blue
// fill — to keep the four sources distinct and legible here.
const SIGNALS: readonly Signal[] = [
  { key: 'email', label: 'Email', glyph: '✉', color: '#B5635A' },
  { key: 'calendar', label: 'Calendar', glyph: 'Cal', color: '#7C8B6B' },
  { key: 'messages', label: 'Messages', glyph: 'Msg', color: '#5B7FA6' },
  { key: 'social', label: 'Social', glyph: '@', color: '#E1306C' },
];

// Converging-circle tints, keyed to the badge colors above so the diagram and
// the badges read as the same four sources. Light/dark variants keep the
// translucent overlaps legible on either background.
const LIGHT_SIGNAL_COLORS: Record<string, string> = {
  email: '#B5635A',
  calendar: '#7C8B6B',
  messages: '#5B7FA6',
  social: '#E1306C',
};
const DARK_SIGNAL_COLORS: Record<string, string> = {
  email: '#E0907F',
  calendar: '#9CB38A',
  messages: '#7FA3C8',
  social: '#EC6A9A',
};

/**
 * The "intersection signal" motif: four translucent circles — one per signal
 * source — converging to a shared center where the app's terracotta node sits.
 * Where the signals overlap is where Dunbar finds the people you've drifted
 * from. Each source wears the connections page's own service badge (same glyph
 * and fill as `connect.tsx`) so the two onboarding screens stay visually
 * consistent, arranged around the converging circles.
 */
function SignalIntersection() {
  const styles = useThemedStyles(makeStyles);
  const dark = useIsDark();
  const colors = dark ? DARK_SIGNAL_COLORS : LIGHT_SIGNAL_COLORS;

  const size = 168;
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.3;
  // Offset each circle from center by less than a radius so all four overlap in
  // the middle into a shared lens.
  const d = r * 0.62;
  const centers = {
    email: { x: cx, y: cy - d },
    calendar: { x: cx + d, y: cy },
    messages: { x: cx, y: cy + d },
    social: { x: cx - d, y: cy },
  } as const;

  const badge = (signal: Signal) => (
    <View style={styles.badge} accessibilityRole="image" accessibilityLabel={signal.label}>
      <View style={[styles.badgeDisc, { backgroundColor: signal.color }]}>
        <Body style={styles.badgeGlyph}>{signal.glyph}</Body>
      </View>
      <Muted style={styles.badgeLabel}>{signal.label}</Muted>
    </View>
  );

  return (
    <View style={styles.diagram}>
      {badge(SIGNALS[0])}
      <View style={styles.diagramMid}>
        {badge(SIGNALS[3])}
        <Svg
          width={size}
          height={size}
          accessibilityLabel="Email, calendar, messages and social signals converging to a shared center">
          {(['email', 'calendar', 'messages', 'social'] as const).map((key) => (
            <Circle
              key={key}
              cx={centers[key].x}
              cy={centers[key].y}
              r={r}
              fill={colors[key]}
              fillOpacity={dark ? 0.32 : 0.24}
              stroke={colors[key]}
              strokeWidth={1.5}
            />
          ))}
          <Circle cx={cx} cy={cy} r={size * 0.09} fill={dark ? '#E09570' : '#C0714B'} />
        </Svg>
        {badge(SIGNALS[1])}
      </View>
      {badge(SIGNALS[2])}
    </View>
  );
}

/**
 * First-run onboarding step shown between Welcome and Connect sources. Explains
 * HOW Dunbar surfaces the people you've lost touch with — by cross-referencing
 * the relationship signals across your email, calendar, messages, and social and
 * looking for where they overlap. Part of the funnel only ("Continue" pushes the
 * connections step); onboarding is completed on the consolidated
 * `connect-sources.tsx` screen (entered with `entry: 'onboarding'`).
 */
export default function Tips() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  // Second onboarding step view (non-PII activation-funnel event); best-effort.
  useEffect(() => {
    void captureEvent('onboarding_step_viewed', { step: 'tips' });
  }, []);
  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Animated.View entering={FadeInDown.duration(700).delay(150)}>
          <Eyebrow style={styles.brand} accessibilityRole="header">
            Intersection
          </Eyebrow>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(350)}>
          <Display style={styles.headline}>
            Where your connections overlap, we find who&apos;s{' '}
            <DisplayEm>slipping away.</DisplayEm>
          </Display>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(650)}>
          <Body style={styles.body}>
            Dunbar looks at who you actually keep up with — across your email, calendar, messages,
            and social — the quiet signals of a real relationship.
          </Body>
        </Animated.View>
        <Animated.View entering={FadeInDown.duration(850).delay(950)}>
          <Body style={styles.body}>
            By cross-referencing where those signals overlap, we surface the people you&apos;ve
            drifted from, so you can reach out before a friendship fades.
          </Body>
        </Animated.View>
      </View>

      <Animated.View entering={ZoomIn.duration(1100).delay(1200)}>
        <SignalIntersection />
      </Animated.View>

      <Animated.View entering={FadeInDown.duration(700).delay(1500)}>
        <Button
          label="Continue"
          onPress={() =>
            router.push({ pathname: '/onboarding/connect-sources', params: { entry: 'onboarding' } })
          }
        />
      </Animated.View>
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      // DESKTOP WEB ONLY: mirror welcome.tsx — cap + center the column and add
      // generous padding so the "Intersection" copy and the converging-circles
      // demo sit comfortably inset in the wide desktop window instead of hugging
      // the edges. Native phone layout is untouched (gated on `Platform.OS`).
      ...(Platform.OS === 'web'
        ? {
            width: '100%',
            maxWidth: 720,
            alignSelf: 'center',
            paddingHorizontal: Spacing.xxxl,
            paddingTop: Spacing.xxxl,
            paddingBottom: Spacing.xxxl,
          }
        : null),
    },
    top: {
      gap: Spacing.md,
    },
    brand: {
      color: c.accent,
      letterSpacing: 0.4,
      marginBottom: Spacing.sm,
    },
    headline: {
      fontSize: 32,
      lineHeight: 38,
    },
    body: {
      marginTop: 2,
    },
    diagram: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.sm,
      marginVertical: Spacing.lg,
    },
    diagramMid: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.md,
    },
    badge: {
      alignItems: 'center',
      gap: 4,
      width: 76,
    },
    badgeDisc: {
      width: 46,
      height: 46,
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeGlyph: {
      color: c.white,
      fontWeight: '700',
      fontSize: 16,
      lineHeight: 22,
    },
    badgeLabel: {
      fontSize: 12,
      fontWeight: '600',
      color: c.inkSecondary,
    },
  });
