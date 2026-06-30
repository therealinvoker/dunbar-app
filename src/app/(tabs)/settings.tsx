import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { Alert, Pressable, Share, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { resetDatabaseSync } from '@/data/init';
import { listPeople, setSetting } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import {
  setThemePref,
  type ThemePref,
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

function ThemeSelector() {
  const styles = useThemedStyles(makeStyles);
  const pref = useThemePref();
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

  const enabled = (useSetting('daily_reachouts_enabled') ?? '1') === '1';
  const paused = (useSetting('paused') ?? '0') === '1';
  const hour = Number(useSetting('daily_reachout_hour') ?? '9');

  const gmailInterest = Number(useSetting('interest_gmail') ?? '0');
  const instagramInterest = Number(useSetting('interest_instagram') ?? '0');

  useEffect(() => {
    syncDailyNudge({ enabled, paused, hour });
  }, [enabled, paused, hour]);

  const toggleEnabled = () => setSetting('daily_reachouts_enabled', enabled ? '0' : '1');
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

  const comingSoon = () =>
    Alert.alert('Backup & sync', 'Sign in with Apple for encrypted backup is coming soon.');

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

      <Eyebrow style={styles.sectionLabel}>Your data</Eyebrow>
      <SettingsGroup
        rows={[
          {
            title: 'Connected accounts',
            sub: 'Contacts · Calendar · Spreadsheet',
            accent: true,
            onPress: () =>
              router.push({ pathname: '/onboarding/connect', params: { entry: 'settings' } }),
          },
          {
            title: 'Review your circles',
            sub: 'Re-sort and adjust who sits where',
            accent: true,
            onPress: () => router.push('/onboarding/review'),
          },
        ]}
      />

      <Eyebrow style={styles.sectionLabel}>Rhythm</Eyebrow>
      <SettingsGroup
        rows={[
          {
            title: 'Daily reach-outs',
            value: enabled ? 'About 3 a day' : 'Off',
            onPress: toggleEnabled,
          },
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
  segments: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 15,
    paddingTop: 8,
    paddingBottom: 15,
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
  footer: {
    textAlign: 'center',
    marginTop: Spacing.xxl,
    color: c.faintest,
  },
  });
