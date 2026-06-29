import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { startCalendarImport, useCalendarSync } from '@/lib/calendar-sync';
import { importContacts, type ImportResult } from '@/lib/contacts';
import { importFromFile } from '@/lib/import-file';
import { recordInterest } from '@/lib/interest';

type Status = 'idle' | 'connecting' | 'connected' | 'unavailable' | 'soon' | 'interested';

type SourceKey = 'contacts' | 'calendar' | 'spreadsheet' | 'gmail' | 'instagram' | 'manual';

type Source = {
  key: SourceKey;
  name: string;
  desc: string;
  glyph: string;
  color: string;
  initial: Status;
};

const SOURCES: Source[] = [
  {
    key: 'contacts',
    name: 'Contacts',
    desc: 'Your address book — the people you already know',
    glyph: 'C',
    color: '#C0714B',
    initial: 'idle',
  },
  {
    key: 'calendar',
    name: 'Calendar',
    desc: 'People you meet with — weekly meetings are a strong signal',
    glyph: 'Cal',
    color: '#7C8B6B',
    initial: 'idle',
  },
  {
    key: 'spreadsheet',
    name: 'Spreadsheet',
    desc: 'Upload XLS, CSV, or Google Sheets — name, email, phone',
    glyph: 'XLS',
    color: '#3F8E7D',
    initial: 'idle',
  },
  {
    key: 'gmail',
    name: 'Gmail / Outlook',
    desc: 'How often you email — frequency only, never content',
    glyph: 'M',
    color: '#B5635A',
    initial: 'idle',
  },
  {
    key: 'instagram',
    name: 'Instagram',
    desc: 'How often you dm — frequency only, never content',
    glyph: 'I',
    color: '#E1306C',
    initial: 'idle',
  },
];

function resultMessage(r: ImportResult): string {
  if (r.unavailable) return 'Not available on this device';
  if (!r.granted) return 'Permission needed — tap to retry';
  if (r.count === 0) return 'No new contacts found';
  return `Imported ${r.count} people`;
}

export default function Connect() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const fromSettings = entry === 'settings';
  const cal = useCalendarSync();
  const [status, setStatus] = useState<Record<SourceKey, Status>>(() =>
    Object.fromEntries(SOURCES.map((s) => [s.key, s.initial])) as Record<SourceKey, Status>,
  );
  const [messages, setMessages] = useState<Partial<Record<SourceKey, string>>>({});

  const setOne = (key: SourceKey, s: Status, msg?: string) => {
    setStatus((prev) => ({ ...prev, [key]: s }));
    if (msg !== undefined) setMessages((prev) => ({ ...prev, [key]: msg }));
  };

  // Persisted interest so the row stays "On the list" across visits.
  const gmailInterested = (useSetting('interest_gmail') ?? '0') !== '0';
  const instagramInterested = (useSetting('interest_instagram') ?? '0') !== '0';
  const interestStatus = (key: SourceKey): Status | undefined => {
    if (key === 'gmail' && gmailInterested) return 'interested';
    if (key === 'instagram' && instagramInterested) return 'interested';
    return undefined;
  };

  // The calendar row reflects the shared, durable sync store so progress
  // persists even if the user leaves this screen — or closes the app — mid-scan.
  const calStatus: Status =
    cal.status === 'running'
      ? 'connecting'
      : cal.status === 'done'
        ? 'connected'
        : cal.status === 'error'
          ? cal.unavailable
            ? 'unavailable'
            : 'idle'
          : status.calendar;
  const calMessage =
    cal.status === 'running'
      ? `Scanning your meetings… ${Math.round(cal.fraction * 100)}%`
      : cal.status === 'done'
        ? cal.imported > 0
          ? `Imported ${cal.imported.toLocaleString()} from your meetings`
          : 'No meeting contacts found'
        : cal.status === 'error'
          ? cal.unavailable
            ? 'Not available on this device'
            : 'Permission needed — tap to retry'
          : undefined;

  const handlePress = async (key: SourceKey) => {
    if (key === 'manual') return;
    if (key === 'gmail' || key === 'instagram') {
      void recordInterest(key);
      setOne(key, 'interested');
      router.push({ pathname: '/onboarding/interest', params: { source: key } });
      return;
    }
    if (key === 'calendar') {
      // Durable + non-blocking: continues in the background if the app closes,
      // progress shown via the shared store.
      startCalendarImport();
      return;
    }
    if (key === 'spreadsheet') {
      setOne('spreadsheet', 'connecting');
      const r = await importFromFile();
      if (r.canceled) {
        setOne('spreadsheet', 'idle');
        return;
      }
      if (r.error) {
        setOne('spreadsheet', 'idle', r.error);
        return;
      }
      setOne(
        'spreadsheet',
        'connected',
        r.count > 0 ? `Imported ${r.count} contacts` : 'No new contacts in that file',
      );
      return;
    }
    setOne(key, 'connecting');
    const result = await importContacts();
    const granted = result.granted && !result.unavailable;
    setOne(
      key,
      result.unavailable ? 'unavailable' : granted ? 'connected' : 'idle',
      resultMessage(result),
    );
  };

  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Eyebrow>{fromSettings ? 'Connected accounts' : 'Step one'}</Eyebrow>
        <Display style={styles.headline}>
          Relationships are a practice, not a personality <DisplayEm>trait.</DisplayEm>
        </Display>
        <Body>
          Dunbar helps your <DisplayEm style={styles.inlineEm}>prioratize</DisplayEm> your
          relationships to surface the people quietly slipping away.
        </Body>

        <View style={styles.list}>
          {SOURCES.map((s) => {
            const st =
              s.key === 'calendar' ? calStatus : interestStatus(s.key) ?? status[s.key];
            const msg = s.key === 'calendar' ? calMessage : messages[s.key];
            return (
              <Card key={s.key} style={styles.row}>
                <View style={[styles.glyph, { backgroundColor: s.color }]}>
                  <Text style={styles.glyphText}>{s.glyph}</Text>
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>{s.name}</Title>
                  <Muted style={styles.rowDesc}>{msg ?? s.desc}</Muted>
                </View>
                <StatusControl status={st} onPress={() => handlePress(s.key)} />
              </Card>
            );
          })}
        </View>
      </View>

      <Button
        label={fromSettings ? 'Done' : 'Start mapping my circles'}
        onPress={() => (fromSettings ? router.back() : router.push('/onboarding/review'))}
      />
    </Screen>
  );
}

function StatusControl({ status, onPress }: { status: Status; onPress: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  if (status === 'connecting') {
    return (
      <View style={[styles.statusPill, styles.connected]}>
        <ActivityIndicator size="small" color={c.muted} />
      </View>
    );
  }
  const isConnected = status === 'connected';
  const isInterested = status === 'interested';
  const isDisabled = status === 'unavailable' || isInterested;
  const quiet = isConnected || isInterested || status === 'soon' || isDisabled;
  const label =
    status === 'connected'
      ? 'Connected'
      : status === 'interested'
        ? 'On the list'
        : status === 'soon'
          ? 'Soon'
          : status === 'unavailable'
            ? 'N/A'
            : 'Connect';
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={[styles.statusPill, quiet ? styles.connected : styles.connect]}>
      <Text style={[styles.statusText, quiet ? styles.connectedText : styles.connectText]}>
        {label}
      </Text>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  top: {
    gap: Spacing.md,
  },
  headline: {
    marginTop: Spacing.xs,
  },
  inlineEm: {
    color: c.ink,
  },
  list: {
    gap: 10,
    marginTop: Spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    paddingVertical: 12,
    paddingHorizontal: 13,
  },
  glyph: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyphText: {
    color: c.white,
    fontWeight: '700',
    fontSize: 14,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowName: {
    fontSize: 15,
  },
  rowDesc: {
    fontSize: 12,
  },
  statusPill: {
    minWidth: 86,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
  },
  connected: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  connect: {
    backgroundColor: c.accent,
  },
  statusText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  connectedText: {
    color: c.muted,
  },
  connectText: {
    color: c.white,
  },
  privacy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    backgroundColor: c.surfaceAlt,
    borderRadius: Radius.lg,
    padding: 13,
    marginTop: Spacing.xs,
  },
  check: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: c.sage,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkMark: {
    color: c.white,
    fontSize: 15,
    fontWeight: '700',
  },
  privacyText: {
    flex: 1,
    color: c.sageInk,
    fontSize: 12.5,
    lineHeight: 17,
  },
  });
