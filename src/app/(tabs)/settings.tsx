import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { InputDialog } from '@/components/InputDialog';
import { InvitePicker } from '@/components/InvitePicker';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import {
  type CircleKey,
  circlePaletteFor,
  type CircleTheme,
  type Palette,
  Radius,
  RING_KEYS,
  Spacing,
} from '@/constants/theme';
import { resetDatabaseSync } from '@/data/init';
import { listPeople, moveCircle, setCadenceDaysForCircle, setSetting } from '@/data/repository';
import { useCadenceDays, useDuplicateCandidates, useSetting } from '@/hooks/use-dunbar-data';
import { resetAppRunCount } from '@/hooks/use-onboarding-hints';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { captureEvent } from '@/lib/analytics';
import {
  setCircleTheme,
  setThemePref,
  type ThemePref,
  useCircleMap,
  useCircles,
  useCircleTheme,
  useColors,
  useThemedStyles,
  useThemePref,
} from '@/hooks/use-theme';
import { syncDailyNudge } from '@/lib/notifications';

const THEME_OPTIONS: { key: ThemePref; label: string }[] = [
  { key: 'system', label: 'System' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
];

/** The four rings previewed on each palette swatch (Inner → Acquaintances). */
const PALETTE_PREVIEW_KEYS = RING_KEYS;

const PALETTE_OPTIONS: { key: CircleTheme; label: string }[] = [
  { key: 'earthtone', label: 'Earthtone' },
  { key: 'bright', label: 'Bright' },
];

/**
 * Appearance controls. Two independent axes: the light/dark axis follows the OS
 * or is forced, and the named color palette (Earthtone / Bright) drives the
 * circle ring colors. They compose freely, so both are offered side by side.
 */
function ThemeSelector() {
  const styles = useThemedStyles(makeStyles);
  const pref = useThemePref();
  const circleTheme = useCircleTheme();
  return (
    <Card padded={false} style={styles.group}>
      <View style={styles.themeHeader}>
        <Title style={styles.rowTitle}>Theme</Title>
        <Muted style={styles.rowSub}>Match your phone, or force light or dark</Muted>
      </View>
      <View style={styles.segments}>
        {THEME_OPTIONS.map((opt) => {
          const active = pref === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => setThemePref(opt.key)}
              style={[styles.segment, active && styles.segmentActive]}>
              <Body style={[styles.segmentText, active && styles.segmentTextActive]}>
                {opt.label}
              </Body>
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.themeHeader, styles.paletteHeader]}>
        <Title style={styles.rowTitle}>Circle colors</Title>
        <Muted style={styles.rowSub}>Warm Earthtone, or a bold Bright look on white</Muted>
      </View>
      <View style={styles.segments}>
        {PALETTE_OPTIONS.map((opt) => {
          const active = circleTheme === opt.key;
          const palette = circlePaletteFor(opt.key);
          return (
            <Pressable
              key={opt.key}
              onPress={() => setCircleTheme(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${opt.label} circle colors`}
              style={[styles.paletteOption, active && styles.paletteOptionActive]}>
              <View style={styles.paletteSwatch}>
                {PALETTE_PREVIEW_KEYS.map((key) => (
                  <View
                    key={key}
                    style={[styles.paletteDot, { backgroundColor: palette[key].color }]}
                  />
                ))}
              </View>
              <Body style={[styles.segmentText, active && styles.paletteTextActive]}>
                {opt.label}
              </Body>
            </Pressable>
          );
        })}
      </View>
    </Card>
  );
}

/** Preset day-counts offered per circle for the reach-out rhythm. */
const RHYTHM_PRESETS = [3, 7, 14, 30, 60, 90, 180, 365] as const;

function rhythmSummary(days: number): string {
  if (days <= 0) return 'never';
  if (days % 365 === 0) return days === 365 ? 'about yearly' : `every ${days} days`;
  if (days % 30 === 0) return days === 30 ? 'about monthly' : `every ${days / 30} months`;
  if (days % 7 === 0) return days === 7 ? 'weekly' : `every ${days / 7} weeks`;
  return `every ${days} days`;
}

/** Collapsible editor for per-circle days between reach-outs (incl. Never/Custom). */
function RhythmEditor() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circles = useCircles();
  const circleMap = useCircleMap();
  const [open, setOpen] = useState(false);
  const [customKey, setCustomKey] = useState<CircleKey | null>(null);
  const cadenceDays = useCadenceDays();

  const submitCustom = (value: string) => {
    const key = customKey;
    setCustomKey(null);
    if (!key) return;
    const days = Math.round(Number(value));
    if (Number.isFinite(days) && days > 0) void setCadenceDaysForCircle(key, days);
  };

  return (
    <Card padded={false} style={[styles.group, styles.rhythmCard]}>
      <Pressable onPress={() => setOpen((o) => !o)} style={styles.row}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>Reach-out rhythm</Title>
          <Muted style={styles.rowSub}>Days between reach-outs for each circle</Muted>
        </View>
        <Body style={[styles.chevron, open && styles.chevronOpen]}>›</Body>
      </Pressable>
      {open
        ? circles.map((circle) => {
            const key = circle.key;
            const current = cadenceDays[key] ?? 0;
            // Terminal (unsorted) circle has no rhythm accent — use a neutral tone.
            const accent = circle.isTerminal ? c.faint : circle.color;
            const isNever = current === 0;
            const isPreset = (RHYTHM_PRESETS as readonly number[]).includes(current);
            const isCustom = !isNever && !isPreset;
            return (
              <View key={key} style={[styles.rhythmRow, styles.divider]}>
                <View style={styles.rhythmHeader}>
                  <View style={[styles.dot, { backgroundColor: accent }]} />
                  <Title style={styles.rowTitle}>{circle.label}</Title>
                  <Muted style={styles.rhythmValue}>
                    {isNever ? 'Never' : `${current}d · ${rhythmSummary(current)}`}
                  </Muted>
                </View>
                <View style={styles.chips}>
                  <Pressable
                    onPress={() => setCadenceDaysForCircle(key, 0)}
                    style={[
                      styles.chip,
                      isNever && { backgroundColor: accent, borderColor: accent },
                    ]}>
                    <Body style={[styles.chipText, isNever && { color: c.white }]}>Never</Body>
                  </Pressable>
                  {RHYTHM_PRESETS.map((days) => {
                    const active = current === days;
                    return (
                      <Pressable
                        key={days}
                        onPress={() => setCadenceDaysForCircle(key, days)}
                        style={[
                          styles.chip,
                          active && { backgroundColor: accent, borderColor: accent },
                        ]}>
                        <Body style={[styles.chipText, active && { color: c.white }]}>{days}</Body>
                      </Pressable>
                    );
                  })}
                  <Pressable
                    onPress={() => setCustomKey(key)}
                    style={[
                      styles.chip,
                      isCustom && { backgroundColor: accent, borderColor: accent },
                    ]}>
                    <Body style={[styles.chipText, isCustom && { color: c.white }]}>
                      {isCustom ? `${current}` : 'Custom'}
                    </Body>
                  </Pressable>
                </View>
              </View>
            );
          })
        : null}
      <InputDialog
        visible={customKey !== null}
        title="Custom rhythm"
        message={
          customKey
            ? `Days between reach-outs for ${circleMap[customKey]?.label ?? customKey}.`
            : undefined
        }
        placeholder="Days, e.g. 21"
        initialValue={customKey ? String(cadenceDays[customKey]) : ''}
        submitLabel="Save"
        keyboardType="number-pad"
        onCancel={() => setCustomKey(null)}
        onSubmit={submitCustom}
      />
    </Card>
  );
}

/** Collapsible editor to reorder the ring circles (Network stays pinned last). */
function CircleOrderEditor() {
  const styles = useThemedStyles(makeStyles);
  const circles = useCircles();
  const [open, setOpen] = useState(false);
  const rings = circles.filter((v) => !v.isTerminal);

  return (
    <Card padded={false} style={[styles.group, styles.rhythmCard]}>
      <Pressable onPress={() => setOpen((o) => !o)} style={styles.row}>
        <View style={styles.rowText}>
          <Title style={styles.rowTitle}>Circle order</Title>
          <Muted style={styles.rowSub}>Reorder circles, closest → most distant</Muted>
        </View>
        <Body style={[styles.chevron, open && styles.chevronOpen]}>›</Body>
      </Pressable>
      {open
        ? rings.map((circle, i) => (
            <View key={circle.key} style={[styles.rhythmRow, styles.divider]}>
              <View style={styles.rhythmHeader}>
                <View style={[styles.dot, { backgroundColor: circle.color }]} />
                <Title style={[styles.rowTitle, styles.orderLabel]}>{circle.label}</Title>
                <View style={styles.orderBtns}>
                  <Pressable
                    disabled={i === 0}
                    onPress={() => moveCircle(circle.key, 'up')}
                    hitSlop={6}
                    style={styles.orderBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Move ${circle.label} closer`}>
                    <Body style={[styles.orderArrow, i === 0 && styles.orderArrowOff]}>▲</Body>
                  </Pressable>
                  <Pressable
                    disabled={i === rings.length - 1}
                    onPress={() => moveCircle(circle.key, 'down')}
                    hitSlop={6}
                    style={styles.orderBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Move ${circle.label} more distant`}>
                    <Body
                      style={[styles.orderArrow, i === rings.length - 1 && styles.orderArrowOff]}>
                      ▼
                    </Body>
                  </Pressable>
                </View>
              </View>
            </View>
          ))
        : null}
    </Card>
  );
}

type Row = {
  title: string;
  sub?: string;
  value?: string;
  accent?: boolean;
  onPress?: () => void;
};

function SettingsGroup({ rows }: { rows: Row[] }) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <Card padded={false} style={styles.group}>
      {rows.map((r, i) => (
        <Pressable
          key={r.title}
          onPress={r.onPress}
          style={[styles.row, i > 0 && styles.divider]}>
          <View style={styles.rowText}>
            <Title style={[styles.rowTitle, r.accent && { color: c.accent }]}>{r.title}</Title>
            {r.sub ? <Muted style={styles.rowSub}>{r.sub}</Muted> : null}
          </View>
          {r.value ? <Muted style={styles.rowValue}>{r.value}</Muted> : null}
          <Body style={styles.chevron}>›</Body>
        </Pressable>
      ))}
    </Card>
  );
}

export default function Settings() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();

  const paused = (useSetting('paused') ?? '0') === '1';
  const hour = Number(useSetting('daily_reachout_hour') ?? '9');

  const gmailInterest = Number(useSetting('interest_gmail') ?? '0');
  const instagramInterest = Number(useSetting('interest_instagram') ?? '0');

  const duplicateClusters = useDuplicateCandidates().clusters.length;

  const invitesSent = Number(useSetting('invites_sent') ?? '0');

  const [featureRequestOpen, setFeatureRequestOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);

  // Cadence is governed by the per-circle rhythm now; nudges run unless paused.
  useEffect(() => {
    syncDailyNudge({ enabled: true, paused, hour });
  }, [paused, hour]);

  const togglePaused = () => setSetting('paused', paused ? '0' : '1');

  const exportData = async () => {
    const people = await listPeople();
    const payload = JSON.stringify(
      { exportedAt: new Date().toISOString(), people },
      null,
      2,
    );
    try {
      await Share.share({ message: payload, title: 'Dunbar data export' });
    } catch {
      Alert.alert('Export', 'Could not open the share sheet on this device.');
    }
  };

  // Free-form feature request → best-effort PostHog event. Capture is fire-and-
  // forget and never throws, so we can confirm optimistically without a crash.
  const submitFeatureRequest = (text: string) => {
    const trimmed = text.trim();
    setFeatureRequestOpen(false);
    if (!trimmed) return;
    void captureEvent('feature_request', {
      text: trimmed,
      platform: Platform.OS,
      app_version: Constants.expoConfig?.version,
    });
    Alert.alert('Thanks!', 'Thanks — your request was sent.');
  };

  const comingSoon = () =>
    Alert.alert('Backup & sync', 'Sign in with Apple for encrypted backup is coming soon.');

  const replayTips = () => {
    // Reset the first-run hint window (swipe/tap cues replay) and show the app
    // intro again, entering as a replay so it returns here when done.
    resetAppRunCount();
    showSuccessToast('Tips will replay');
    router.push({ pathname: '/onboarding/welcome', params: { entry: 'settings' } });
  };

  const resetApp = () =>
    Alert.alert(
      'Reset app & start over',
      'This wipes all data on this device and replays first-run onboarding with fresh sample data. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: () => {
            resetDatabaseSync();
            router.replace('/onboarding/welcome');
          },
        },
      ],
    );

  return (
    <Screen tabBarPadding contentStyle={styles.content}>
      <Eyebrow>Dunbar</Eyebrow>
      <Display style={styles.headline}>Settings</Display>

      <Pressable
        onPress={() => setInviteOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Invite a friend">
        <Card style={styles.inviteCard}>
          <View style={styles.inviteIcon}>
            <Body style={styles.inviteIconGlyph}>＋</Body>
          </View>
          <View style={styles.inviteText}>
            <Title style={styles.inviteTitle}>Invite a friend</Title>
            <Muted style={styles.inviteSub}>
              {invitesSent > 0
                ? `You've invited ${invitesSent} ${invitesSent === 1 ? 'friend' : 'friends'}`
                : 'Share Dunbar with someone you care about'}
            </Muted>
          </View>
          <Body style={styles.inviteChevron}>›</Body>
        </Card>
      </Pressable>

      <Eyebrow style={styles.sectionLabel}>Your data</Eyebrow>
      <SettingsGroup
        rows={[
          {
            title: 'Connections',
            sub: 'Contacts · Calendar · Spreadsheet',
            onPress: () =>
              router.push({ pathname: '/onboarding/connect', params: { entry: 'settings' } }),
          },
          {
            title: 'Review your circles',
            sub: 'Re-sort and adjust who sits where',
            onPress: () => router.push('/onboarding/review'),
          },
          {
            title: 'Add a circle',
            sub: 'Create a custom circle with its own rhythm',
            onPress: () => router.push('/new-circle'),
          },
          {
            title: 'Clean up contacts',
            sub: 'Tidy names and numbers, merge duplicates',
            value: duplicateClusters > 0 ? String(duplicateClusters) : undefined,
            onPress: () => router.push('/duplicates'),
          },
        ]}
      />

      <Eyebrow style={styles.sectionLabel}>Circles</Eyebrow>
      <CircleOrderEditor />

      <Eyebrow style={styles.sectionLabel}>Rhythm</Eyebrow>
      <RhythmEditor />
      <SettingsGroup
        rows={[
          {
            title: 'Pause for a while',
            value: paused ? 'On' : 'Off',
            onPress: togglePaused,
          },
        ]}
      />

      <Eyebrow style={styles.sectionLabel}>Appearance</Eyebrow>
      <ThemeSelector />

      <Eyebrow style={styles.sectionLabel}>Privacy</Eyebrow>
      <SettingsGroup
        rows={[
          { title: 'On-device data', sub: 'Everything stays on your iPhone' },
          {
            title: 'Backup & sync',
            sub: 'Sign in with Apple to enable',
            accent: true,
            onPress: comingSoon,
          },
          { title: 'Export my data', value: 'Share', onPress: exportData },
        ]}
      />

      <Eyebrow style={styles.sectionLabel}>Support</Eyebrow>
      <SettingsGroup
        rows={[
          {
            title: 'Replay tips',
            sub: 'Show the intro and swipe & tap hints again',
            onPress: replayTips,
          },
          {
            title: 'Request a feature',
            sub: 'Tell us what you’d like Dunbar to do',
            onPress: () => setFeatureRequestOpen(true),
          },
        ]}
      />

      {__DEV__ ? (
        <>
          <Eyebrow style={styles.sectionLabel}>Developer</Eyebrow>
          <SettingsGroup
            rows={[
              {
                title: 'Connection interest (this device)',
                sub: `Gmail/Outlook ${gmailInterest} · Instagram ${instagramInterest} — global counts live in PostHog`,
              },
              {
                title: 'Reset app & start over',
                sub: 'Wipe data and replay first-run onboarding',
                onPress: resetApp,
              },
            ]}
          />
        </>
      ) : null}

      <Muted style={styles.footer}>Dunbar v1.0 · made for slow, steady friendship</Muted>

      <InputDialog
        visible={featureRequestOpen}
        title="Request a feature"
        message="What would make Dunbar better for you?"
        placeholder="Tell us what you’d like to see…"
        submitLabel="Send"
        autoCapitalize="sentences"
        multiline
        onCancel={() => setFeatureRequestOpen(false)}
        onSubmit={submitFeatureRequest}
      />

      <InvitePicker visible={inviteOpen} onClose={() => setInviteOpen(false)} />
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
  },
  headline: {
    marginTop: Spacing.xs,
  },
  inviteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    marginTop: Spacing.lg,
    borderColor: c.accentSoft,
  },
  inviteIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.accent,
  },
  inviteIconGlyph: {
    color: c.white,
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '600',
  },
  inviteText: {
    flex: 1,
    gap: 3,
  },
  inviteTitle: {
    fontSize: 16,
    color: c.accent,
  },
  inviteSub: {
    fontSize: 12.5,
  },
  inviteChevron: {
    color: c.faintest,
    fontSize: 22,
    marginTop: -2,
  },
  sectionLabel: {
    marginTop: Spacing.xl,
    marginBottom: 10,
  },
  group: {
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 15,
    paddingVertical: 14,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  rowText: {
    flex: 1,
    gap: 3,
  },
  rowTitle: {
    fontSize: 15,
  },
  rowSub: {
    fontSize: 12.5,
  },
  rowValue: {
    color: c.muted,
    fontSize: 13,
  },
  themeHeader: {
    paddingHorizontal: 15,
    paddingTop: 14,
    paddingBottom: 4,
    gap: 3,
  },
  paletteHeader: {
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: c.border,
    marginTop: 4,
  },
  segments: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 15,
    paddingTop: 8,
    paddingBottom: 15,
  },
  paletteOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 9,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  paletteOptionActive: {
    borderColor: c.accent,
    backgroundColor: c.surfaceAlt,
  },
  paletteSwatch: {
    flexDirection: 'row',
    gap: 3,
  },
  paletteDot: {
    width: 9,
    height: 9,
    borderRadius: Radius.pill,
  },
  paletteTextActive: {
    color: c.ink,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  segmentActive: {
    backgroundColor: c.accent,
    borderColor: c.accent,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: c.muted,
  },
  segmentTextActive: {
    color: c.white,
  },
  chevron: {
    color: c.faintest,
    fontSize: 22,
    marginTop: -2,
  },
  chevronOpen: {
    transform: [{ rotate: '90deg' }],
  },
  rhythmCard: {
    marginTop: 10,
  },
  rhythmRow: {
    paddingHorizontal: 15,
    paddingVertical: 12,
    gap: 10,
  },
  rhythmHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: Radius.pill,
  },
  rhythmValue: {
    flex: 1,
    textAlign: 'right',
    color: c.muted,
    fontSize: 12,
  },
  orderLabel: {
    flex: 1,
  },
  orderBtns: {
    flexDirection: 'row',
    gap: 4,
  },
  orderBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  orderArrow: {
    color: c.accent,
    fontSize: 15,
    fontWeight: '700',
  },
  orderArrowOff: {
    color: c.faintest,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    minWidth: 42,
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: c.inkSecondary,
  },
  footer: {
    textAlign: 'center',
    marginTop: Spacing.xxl,
    color: c.faintest,
  },
  });
