import * as AuthSession from 'expo-auth-session';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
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
import {
  GOOGLE_DISCOVERY,
  GOOGLE_IOS_CLIENT_ID,
  GOOGLE_REVERSED_CLIENT_ID,
  GOOGLE_SCOPES,
  importGmail,
} from '@/lib/gmail';
import { importGoogleCalendar } from '@/lib/google-calendar';
import { importFromFile } from '@/lib/import-file';
import { recordInterest } from '@/lib/interest';

// Required so the in-app browser closes itself after the OAuth redirect.
WebBrowser.maybeCompleteAuthSession();

const GMAIL_REDIRECT_URI = AuthSession.makeRedirectUri({
  native: `${GOOGLE_REVERSED_CLIENT_ID}:/oauthredirect`,
});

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
    name: 'Google',
    desc: 'Gmail + Calendar frequency — never content',
    glyph: 'G',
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

  // Instagram is still interest-only; Gmail is now a real connector.
  const instagramInterested = (useSetting('interest_instagram') ?? '0') !== '0';
  const interestStatus = (key: SourceKey): Status | undefined => {
    if (key === 'instagram' && instagramInterested) return 'interested';
    return undefined;
  };

  // Gmail OAuth (PKCE, on-device). We exchange the code → token in the effect
  // below, then scan header metadata to rank who you email most.
  const [gmailRequest, gmailResponse, gmailPrompt] = AuthSession.useAuthRequest(
    {
      clientId: GOOGLE_IOS_CLIENT_ID,
      scopes: GOOGLE_SCOPES,
      redirectUri: GMAIL_REDIRECT_URI,
      usePKCE: true,
    },
    GOOGLE_DISCOVERY,
  );

  useEffect(() => {
    if (!gmailResponse) return;
    if (gmailResponse.type !== 'success') {
      // dismiss / cancel / error — let the user retry.
      setOne('gmail', 'idle');
      return;
    }
    const code = gmailResponse.params.code;
    if (!code || !gmailRequest) {
      setOne('gmail', 'idle', "Couldn't connect — tap to retry");
      return;
    }
    (async () => {
      try {
        const token = await AuthSession.exchangeCodeAsync(
          {
            clientId: GOOGLE_IOS_CLIENT_ID,
            code,
            redirectUri: GMAIL_REDIRECT_URI,
            extraParams: { code_verifier: gmailRequest.codeVerifier ?? '' },
          },
          GOOGLE_DISCOVERY,
        );
        const mail = await importGmail(token.accessToken, (f) =>
          setOne('gmail', 'connecting', `Reading your email… ${Math.round(f * 100)}%`),
        );
        const cal = await importGoogleCalendar(token.accessToken, (f) =>
          setOne('gmail', 'connecting', `Reading your calendar… ${Math.round(f * 100)}%`),
        );
        const sorted = mail.created + mail.promoted + cal.people;
        setOne(
          'gmail',
          'connected',
          sorted > 0
            ? `Sorted ${sorted} people from ${mail.account}`
            : `Connected ${mail.account} — no frequent contacts yet`,
        );
      } catch {
        setOne('gmail', 'idle', "Couldn't read your mail — tap to retry");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gmailResponse]);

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
    if (key === 'gmail') {
      if (!gmailRequest) return;
      setOne('gmail', 'connecting', 'Opening Google…');
      void gmailPrompt();
      return;
    }
    if (key === 'instagram') {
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
