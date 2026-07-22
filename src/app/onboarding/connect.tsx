import * as AuthSession from 'expo-auth-session';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { CalendarConnectedMenu } from '@/components/CalendarConnectedMenu';
import { Card } from '@/components/Card';
import { DisconnectCalendarDialog } from '@/components/DisconnectCalendarDialog';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  CAL_CONNECTED_SETTING_KEY,
  disconnectCalendar,
  getSetting,
  setSetting,
} from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  addOrUpdateCalendarAccount,
  calendarAccountsSubtitle,
  parseCalendarAccounts,
  serializeCalendarAccounts,
} from '@/lib/calendar-accounts';
import { startCalendarImport, useCalendarSync } from '@/lib/calendar-sync';
import { notifyImportComplete } from '@/lib/circle-resort';
import { GOOGLE_CALENDAR_CLIENT, GOOGLE_DISCOVERY } from '@/lib/gmail';
import { importGoogleCalendar } from '@/lib/google-calendar';
import { importFromFile } from '@/lib/import-file';
import { recordInterest } from '@/lib/interest';
import { metaImportToast, useMetaImport, type MetaTarget } from '@/lib/meta-import';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import {
  CONTACTS_IMPORTED_KEY,
  contactsSettingsOpened,
  rescoreInBackground,
  startContactsImport,
  useContactsImport,
} from '@/lib/scoring';

// Required so the in-app browser closes itself after the OAuth redirect.
WebBrowser.maybeCompleteAuthSession();

// Persisted "connected" marker for the Calendar OAuth source, so the row keeps
// showing Connected when the screen is reopened (e.g. from Settings) or after
// relaunch. We store the success summary string so the message survives too.
// Shared with the repository so connect + disconnect write/clear the same key.
const CAL_GOOGLE_KEY = CAL_CONNECTED_SETTING_KEY;

// The Calendar OAuth client has its own redirect scheme (the reversed client
// id), so the consent screen stays scope-specific.
const CALENDAR_REDIRECT_URI = AuthSession.makeRedirectUri({
  native: `${GOOGLE_CALENDAR_CLIENT.reversedClientId}:/oauthredirect`,
});

type Status = 'idle' | 'connecting' | 'connected' | 'unavailable' | 'soon' | 'interested';

/**
 * Every connectable target. Mail and Calendar are *groups* of providers; the
 * rest are single-action rows. Microsoft is interest-only for now.
 */
type ConnectKey =
  | 'contacts'
  | 'spreadsheet'
  | 'mail_ms'
  | 'cal_iphone'
  | 'cal_gmail'
  | 'cal_ms'
  | 'social_messages'
  | 'social_messenger'
  | 'social_whatsapp'
  | 'social_instagram'
  | 'social_x';

type Simple = {
  key: ConnectKey;
  name: string;
  desc: string;
  glyph: string;
  color: string;
  /** optional "get our template" link shown under the description */
  templateUrl?: string;
};

// Hosted spreadsheet template (name/email/phone + birthday/mailing address/notes)
// served as a static asset by the Dunbar website Worker. Opening it in the
// browser downloads a CSV the user can fill in and re-import.
const SPREADSHEET_TEMPLATE_URL = 'https://thedunbar.app/spreadsheet-template.csv';

type Provider = { key: ConnectKey; name: string; desc: string };

type Group = {
  key: 'mail' | 'calendar' | 'social';
  name: string;
  desc: string;
  glyph: string;
  color: string;
  providers: Provider[];
};

const CONTACTS: Simple = {
  key: 'contacts',
  name: 'Contacts',
  desc: 'Your address book — the people you already know',
  glyph: 'C',
  color: '#C0714B',
};

const MAIL: Group = {
  key: 'mail',
  name: 'Mail',
  desc: 'Who you email most — frequency only, never content',
  glyph: '✉',
  color: '#B5635A',
  providers: [
    { key: 'mail_ms', name: 'Microsoft 365 / Outlook', desc: 'Coming soon — tap to register interest' },
  ],
};

const CALENDAR: Group = {
  key: 'calendar',
  name: 'Calendar',
  desc: 'People you meet with — weekly meetings are a strong signal',
  glyph: 'Cal',
  color: '#7C8B6B',
  providers: [
    { key: 'cal_iphone', name: 'iPhone', desc: 'Any calendar synced to this device' },
    { key: 'cal_gmail', name: 'Google Calendar', desc: 'Meetings & attendees — read-only' },
    { key: 'cal_ms', name: 'Microsoft 365 / Outlook', desc: 'Coming soon — tap to register interest' },
  ],
};

const SOCIAL: Group = {
  key: 'social',
  name: 'Messaging and Social',
  desc: 'How often you message — frequency only, never content',
  glyph: '@',
  color: '#E1306C',
  providers: [
    {
      key: 'social_messages',
      name: 'Messages',
      desc: 'Export from your Mac — frequency only, never message text',
    },
    {
      key: 'social_instagram',
      name: 'Instagram',
      desc: 'Import your data export — message frequency only',
    },
    {
      key: 'social_messenger',
      name: 'Messenger & Facebook',
      desc: 'Import your data export — messages and friends',
    },
    {
      key: 'social_whatsapp',
      name: 'WhatsApp',
      desc: 'Export a chat — message frequency only, one conversation at a time',
    },
    { key: 'social_x', name: 'X', desc: 'Coming soon — tap to register interest' },
  ],
};

const SPREADSHEET: Simple = {
  key: 'spreadsheet',
  name: 'Spreadsheet',
  desc: 'Upload XLS, CSV, or Google Sheets — name, email, phone, birthday, address, notes',
  glyph: 'XLS',
  color: '#3F8E7D',
  templateUrl: SPREADSHEET_TEMPLATE_URL,
};

const ALL_KEYS: ConnectKey[] = [
  CONTACTS.key,
  SPREADSHEET.key,
  ...MAIL.providers.map((p) => p.key),
  ...CALENDAR.providers.map((p) => p.key),
  ...SOCIAL.providers.map((p) => p.key),
];

export default function Connect() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const fromSettings = entry === 'settings';
  const cal = useCalendarSync();
  const imp = useContactsImport();
  // Toast only on a running→done transition so remounting with a stale "done"
  // status (same session) does not re-fire feedback.
  const prevContactsStatus = useRef(imp.status);
  useEffect(() => {
    const prev = prevContactsStatus.current;
    prevContactsStatus.current = imp.status;
    if (prev === 'running' && imp.status === 'done') {
      showSuccessToast('Contacts updated');
    }
  }, [imp.status]);

  const [status, setStatus] = useState<Record<ConnectKey, Status>>(
    () => Object.fromEntries(ALL_KEYS.map((k) => [k, 'idle'])) as Record<ConnectKey, Status>,
  );
  const [messages, setMessages] = useState<Partial<Record<ConnectKey, string>>>({});
  const [open, setOpen] = useState<Record<Group['key'], boolean>>({
    mail: false,
    calendar: false,
    social: false,
  });
  const [showCalDisconnect, setShowCalDisconnect] = useState(false);
  const [showCalMenu, setShowCalMenu] = useState(false);

  const setOne = (key: ConnectKey, s: Status, msg?: string) => {
    setStatus((prev) => ({ ...prev, [key]: s }));
    if (msg !== undefined) setMessages((prev) => ({ ...prev, [key]: msg }));
  };

  // X + Microsoft are interest-only; Google Calendar / Messages (Mac CSV export)
  // / Instagram + Messenger (Meta data export) / WhatsApp (chat export) are real
  // import paths.
  const xInterested = (useSetting('interest_x') ?? '0') !== '0';
  const microsoftInterested = (useSetting('interest_microsoft') ?? '0') !== '0';
  const interestStatus = (key: ConnectKey): Status | undefined => {
    if (key === 'social_x' && xInterested) return 'interested';
    if ((key === 'mail_ms' || key === 'cal_ms') && microsoftInterested) return 'interested';
    return undefined;
  };

  // Meta (Instagram / Messenger+Facebook) archive import runs off the press
  // handler with progress published through a shared store; reflect it on the
  // matching row. The picker + instructions live on the meta-helper screen.
  const meta = useMetaImport();
  const prevMetaStatus = useRef(meta.status);
  useEffect(() => {
    const prev = prevMetaStatus.current;
    prevMetaStatus.current = meta.status;
    if (prev === 'running' && meta.status === 'done') {
      // HTML archives (Meta's default) append a non-blocking "re-request JSON" nudge; JSON: none.
      showSuccessToast(metaImportToast(meta));
    }
  }, [meta]);
  const metaTargetFor = (key: ConnectKey): MetaTarget | undefined =>
    key === 'social_instagram' ? 'instagram' : key === 'social_messenger' ? 'facebook' : undefined;
  const metaStatusFor = (key: ConnectKey): Status | undefined => {
    const target = metaTargetFor(key);
    if (!target || meta.target !== target) return undefined;
    if (meta.status === 'running') return 'connecting';
    if (meta.status === 'done') return 'connected';
    if (meta.status === 'error') return 'idle';
    return undefined;
  };
  const metaMessageFor = (key: ConnectKey): string | undefined => {
    const target = metaTargetFor(key);
    if (!target || meta.target !== target) return undefined;
    if (meta.status === 'running') return `Reading your messages… ${Math.round(meta.fraction * 100)}%`;
    if (meta.status === 'done') {
      const total = meta.imported + meta.updated;
      return total > 0 ? `Sorted ${total} people from your messages` : 'No new people in that file';
    }
    if (meta.status === 'error') return meta.error;
    return undefined;
  };

  // --- Calendar OAuth: read-only Google Calendar (separate scope-specific client) ---
  const [calRequest, calResponse, calPrompt] = AuthSession.useAuthRequest(
    {
      clientId: GOOGLE_CALENDAR_CLIENT.clientId,
      scopes: GOOGLE_CALENDAR_CLIENT.scopes,
      redirectUri: CALENDAR_REDIRECT_URI,
      usePKCE: true,
      // Always show the account picker so a different account can be chosen for
      // "Add another" / "Refresh" (Google otherwise silently reuses the last
      // account). First connect just picks the single account — still works.
      extraParams: { prompt: 'select_account' },
    },
    GOOGLE_DISCOVERY,
  );

  useEffect(() => {
    if (!calResponse) return;
    if (calResponse.type !== 'success') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the auth tile in response to an external OAuth redirect result
      setOne('cal_gmail', 'idle');
      return;
    }
    const code = calResponse.params.code;
    if (!code || !calRequest) {
      setOne('cal_gmail', 'idle', "Couldn't connect — tap to retry");
      return;
    }
    (async () => {
      try {
        const token = await AuthSession.exchangeCodeAsync(
          {
            clientId: GOOGLE_CALENDAR_CLIENT.clientId,
            code,
            redirectUri: CALENDAR_REDIRECT_URI,
            extraParams: { code_verifier: calRequest.codeVerifier ?? '' },
          },
          GOOGLE_DISCOVERY,
        );
        const result = await importGoogleCalendar(token.accessToken, (f) =>
          setOne('cal_gmail', 'connecting', `Reading your calendar… ${Math.round(f * 100)}%`),
        );
        const msg =
          result.people > 0
            ? `Sorted ${result.people} people from your meetings`
            : 'Connected — no frequent meeting contacts yet';
        // Add-or-update this account in the connected list (read fresh so a
        // sequential "Add another" sees the just-persisted account), then show
        // a subtitle that reflects every connected account.
        const existing = parseCalendarAccounts(await getSetting(CAL_GOOGLE_KEY));
        const accounts = addOrUpdateCalendarAccount(existing, { email: result.email, message: msg });
        void setSetting(CAL_GOOGLE_KEY, serializeCalendarAccounts(accounts));
        setOne('cal_gmail', 'connected', calendarAccountsSubtitle(accounts) ?? msg);
        rescoreInBackground();
        void notifyImportComplete('calendar');
      } catch {
        setOne('cal_gmail', 'idle', "Couldn't read your calendar — tap to retry");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calResponse]);

  // The iPhone calendar row reflects the shared, durable sync store so progress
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
          : status.cal_iphone;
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

  // Contacts import + scoring runs in the background; reflect the shared store.
  // The persisted flag keeps the row "Connected" across app restarts (the
  // in-memory store resets each launch) — tapping again re-imports + rescore.
  const contactsEverImported = (useSetting(CONTACTS_IMPORTED_KEY) ?? '0') !== '0';
  const contactsStatus: Status =
    imp.status === 'running'
      ? 'connecting'
      : imp.status === 'done'
        ? 'connected'
        : imp.status === 'error'
          ? imp.unavailable
            ? 'unavailable'
            : 'idle'
          : contactsEverImported
            ? 'connected'
            : status.contacts;
  const contactsMessage =
    imp.status === 'running'
      ? `Syncing… ${Math.round(imp.fraction * 100)}% — you can leave`
      : imp.status === 'done'
        ? imp.imported > 0
          ? `Imported ${imp.imported.toLocaleString()} contacts`
          : 'Contacts updated'
        : imp.status === 'error'
          ? imp.unavailable
            ? 'Not available on this device'
            : imp.needsSettings
              ? 'Open Settings to allow Contacts'
              : imp.needsPermission
                ? 'Permission needed — tap to retry'
                : "Couldn't import contacts — tap to retry"
          : contactsEverImported
            ? 'Connected — tap to refresh'
            : undefined;

  // Google Calendar connection persists across navigation + relaunch via
  // settings (the in-memory status resets each mount). The live session status
  // wins while connecting/connected; otherwise we fall back to the saved marker.
  const calGoogleSaved = useSetting(CAL_GOOGLE_KEY);
  const calAccounts = parseCalendarAccounts(calGoogleSaved);
  const googleStatus = (key: ConnectKey): Status => {
    const s = status[key];
    if (s === 'connecting' || s === 'connected') return s;
    return calAccounts.length > 0 ? 'connected' : s;
  };
  const googleMessage = (key: ConnectKey): string | undefined =>
    messages[key] ?? calendarAccountsSubtitle(calAccounts);

  const statusFor = (key: ConnectKey): Status =>
    key === 'cal_iphone'
      ? calStatus
      : key === 'contacts'
        ? contactsStatus
        : key === 'cal_gmail'
          ? googleStatus('cal_gmail')
          : metaStatusFor(key) ?? interestStatus(key) ?? status[key];
  const messageFor = (key: ConnectKey): string | undefined =>
    key === 'cal_iphone'
      ? calMessage
      : key === 'contacts'
        ? contactsMessage
        : key === 'cal_gmail'
          ? googleMessage('cal_gmail')
          : metaMessageFor(key) ?? messages[key];

  // Disconnect is local-only: the Calendar OAuth token was used once and never
  // stored, so there's nothing server-side to revoke. Clearing the marker (and
  // optionally the imported meetings) reverts the row to a connectable state.
  const handleDisconnectCalendar = (removeMeetings: boolean) => {
    setShowCalDisconnect(false);
    setStatus((prev) => ({ ...prev, cal_gmail: 'idle' }));
    setMessages((prev) => ({ ...prev, cal_gmail: undefined }));
    void disconnectCalendar({ removeMeetings });
    showSuccessToast(
      removeMeetings ? 'Calendar disconnected · meetings removed' : 'Calendar disconnected',
    );
  };

  // Kick off the Calendar OAuth (shared by first-connect, "Add another", and
  // "Refresh"). Success is handled by the calResponse effect above, which
  // imports and records the account into the connected list.
  const startCalendarOAuth = () => {
    if (!calRequest) return;
    setOne('cal_gmail', 'connecting', 'Opening Google…');
    void calPrompt();
  };

  const handlePress = async (key: ConnectKey) => {
    switch (key) {
      case 'cal_gmail':
        // A connected row opens the account menu (Add another / Refresh /
        // Disconnect); otherwise start the first-connect OAuth flow.
        if (statusFor('cal_gmail') === 'connected') {
          setShowCalMenu(true);
          return;
        }
        startCalendarOAuth();
        return;
      case 'cal_iphone':
        // Durable + non-blocking: continues in the background if the app closes.
        startCalendarImport();
        return;
      case 'mail_ms':
      case 'cal_ms':
        void recordInterest('microsoft');
        router.push({ pathname: '/onboarding/interest', params: { source: 'microsoft' } });
        return;
      case 'social_messages':
        // Real (manual) import path: the macOS helper exports Messages chat.db to
        // a CSV that the user then imports via the Spreadsheet connector. No interest call.
        router.push('/onboarding/messages-helper');
        return;
      case 'social_instagram':
        // Real import path: the Meta "Download Your Information" JSON archive is
        // unzipped + parsed on-device. Show the how-to + picker screen first.
        router.push({ pathname: '/onboarding/meta-helper', params: { target: 'instagram' } });
        return;
      case 'social_messenger':
        router.push({ pathname: '/onboarding/meta-helper', params: { target: 'facebook' } });
        return;
      case 'social_whatsapp':
        // Real import path: the user exports a single WhatsApp chat (Export Chat
        // → Without Media) and picks the .zip; it's unzipped + parsed on-device.
        // Show the how-to + picker screen first.
        router.push('/onboarding/whatsapp-helper');
        return;
      case 'social_x':
        void recordInterest('x');
        router.push({ pathname: '/onboarding/interest', params: { source: 'x' } });
        return;
      case 'spreadsheet': {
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
        const changed = r.count > 0 || (r.updated ?? 0) > 0;
        setOne(
          'spreadsheet',
          'connected',
          r.count > 0
            ? `Imported ${r.count} contacts`
            : (r.updated ?? 0) > 0
              ? `Updated ${r.updated} contacts`
              : 'No new contacts in that file',
        );
        if (changed) {
          rescoreInBackground();
          void notifyImportComplete('spreadsheet', { added: r.count, updated: r.updated ?? 0 });
        }
        return;
      }
      case 'contacts':
        // Permanently denied: system will not re-prompt — open Settings instead.
        if (imp.status === 'error' && imp.needsSettings) {
          contactsSettingsOpened();
          void Linking.openSettings();
          return;
        }
        // Non-blocking: imports the full address book then rescores, with
        // progress surfaced via the shared store (handles thousands of rows).
        startContactsImport();
        return;
    }
  };

  const renderSimple = (s: Simple) => (
    <Card key={s.key} style={styles.row}>
      <View style={[styles.glyph, { backgroundColor: s.color }]}>
        <Text style={styles.glyphText}>{s.glyph}</Text>
      </View>
      <View style={styles.rowText}>
        <Title style={styles.rowName}>{s.name}</Title>
        <Muted style={styles.rowDesc}>
          {messageFor(s.key) ?? s.desc}
          {s.templateUrl ? (
            <>
              {' ('}
              <Text
                accessibilityRole="link"
                accessibilityLabel="Get our spreadsheet template"
                style={styles.templateLink}
                onPress={() => void Linking.openURL(s.templateUrl as string)}>
                template
              </Text>
              {')'}
            </>
          ) : null}
        </Muted>
      </View>
      <StatusControl status={statusFor(s.key)} onPress={() => handlePress(s.key)} />
    </Card>
  );

  const renderGroup = (g: Group) => {
    const isOpen = open[g.key];
    // Surface a connected provider on the collapsed header so a real connection
    // (e.g. Google Calendar) isn't hidden behind a generic "Connect" pill.
    const anyConnected = g.providers.some((p) => statusFor(p.key) === 'connected');
    return (
      <Card key={g.key} style={styles.group}>
        <Pressable
          onPress={() => setOpen((p) => ({ ...p, [g.key]: !p[g.key] }))}
          style={styles.groupHeader}
          hitSlop={6}>
          <View style={[styles.glyph, { backgroundColor: g.color }]}>
            <Text style={styles.glyphText}>{g.glyph}</Text>
          </View>
          <View style={styles.rowText}>
            <Title style={styles.rowName}>{g.name}</Title>
            <Muted style={styles.rowDesc}>{g.desc}</Muted>
          </View>
          {isOpen ? (
            <Text style={styles.chevron}>▾</Text>
          ) : (
            <StatusControl
              status={anyConnected ? 'connected' : 'idle'}
              onPress={() => setOpen((p) => ({ ...p, [g.key]: true }))}
            />
          )}
        </Pressable>

        {isOpen
          ? g.providers.map((p) => (
              <View key={p.key} style={styles.providerRow}>
                <View style={styles.providerText}>
                  <Title style={styles.providerName}>{p.name}</Title>
                  <Muted style={styles.rowDesc}>{messageFor(p.key) ?? p.desc}</Muted>
                </View>
                <StatusControl status={statusFor(p.key)} onPress={() => handlePress(p.key)} />
              </View>
            ))
          : null}
      </Card>
    );
  };

  // First-run CTA: complete onboarding and land directly in Circles, where an
  // animated guided tour runs (replacing the old "review your circles" step and
  // its Inner≥5 gate). The Settings entry keeps its plain "Done" (`router.back`).
  const finishOnboarding = async () => {
    await setSetting('onboarding_complete', '1');
    void syncDailyNudgeFromSettings();
    router.replace('/(tabs)/circles');
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <View style={styles.top}>
          <Eyebrow>{fromSettings ? 'Mail and Calendar' : 'Add Connections'}</Eyebrow>
          <Display style={styles.headline}>
            Connect your services and we&apos;ll help group your friendships by{' '}
            <DisplayEm>strength.</DisplayEm>
          </Display>
          <Body>
            The more you connect, the more accurately Dunbar can surface the people quietly
            slipping away.
          </Body>

          <View style={styles.list}>
            {renderSimple(CONTACTS)}
            {renderGroup(MAIL)}
            {renderGroup(CALENDAR)}
            {renderGroup(SOCIAL)}
            {renderSimple(SPREADSHEET)}
          </View>

          <View style={styles.notes}>
            <Muted style={styles.note}>Your data stays on your device — you&apos;re in control.</Muted>
            <Muted style={styles.note}>Add more connections anytime in Settings.</Muted>
          </View>
        </View>

        {/* Clears the pinned footer so the last card isn't hidden behind it. */}
        <View style={styles.footerSpacer} />
      </Screen>

      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.md }]}>
        <Button
          label={fromSettings ? 'Done' : 'See my circles'}
          onPress={() => {
            if (fromSettings) router.back();
            else void finishOnboarding();
          }}
        />
      </View>

      <CalendarConnectedMenu
        visible={showCalMenu}
        onAddAnother={() => {
          setShowCalMenu(false);
          startCalendarOAuth();
        }}
        onRefresh={() => {
          setShowCalMenu(false);
          startCalendarOAuth();
        }}
        onDisconnect={() => {
          setShowCalMenu(false);
          setShowCalDisconnect(true);
        }}
        onCancel={() => setShowCalMenu(false)}
      />

      <DisconnectCalendarDialog
        visible={showCalDisconnect}
        onDisconnect={handleDisconnectCalendar}
        onCancel={() => setShowCalDisconnect(false)}
      />
    </View>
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
  root: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
  },
  top: {
    gap: Spacing.md,
  },
  footerSpacer: {
    height: 72,
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.md,
    backgroundColor: c.bg,
    borderTopWidth: 1,
    borderTopColor: c.border,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: -3 },
  },
  headline: {
    marginTop: Spacing.xs,
  },
  list: {
    gap: 10,
    marginTop: Spacing.sm,
  },
  notes: {
    gap: Spacing.xs,
    marginTop: Spacing.lg,
  },
  note: {
    fontSize: 13,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    paddingVertical: 12,
    paddingHorizontal: 13,
  },
  group: {
    paddingVertical: 12,
    paddingHorizontal: 13,
    gap: 4,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
  },
  chevron: {
    color: c.faintest,
    fontSize: 14,
    width: 16,
    textAlign: 'center',
  },
  providerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 12,
    marginTop: 8,
    marginLeft: 51,
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  providerText: {
    flex: 1,
    gap: 2,
  },
  providerName: {
    fontSize: 14,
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
  templateLink: {
    color: c.accent,
    fontWeight: '600',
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
