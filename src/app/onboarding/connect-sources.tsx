import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { setSetting } from '@/data/repository';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { notifyImportComplete } from '@/lib/circle-resort';
import { importFromFile } from '@/lib/import-file';
import { metaImportToast, startMetaImport, useMetaImport, type MetaTarget } from '@/lib/meta-import';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { rescoreInBackground, startContactsImport, useContactsImport } from '@/lib/scoring';

// Hosted spreadsheet template (name/email/phone + birthday/mailing address/notes) served as a
// static asset by the Dunbar website Worker. Opening it downloads a CSV the user fills in and
// re-imports. Shared verbatim with the legacy `onboarding/connect` screen's Spreadsheet row.
const SPREADSHEET_TEMPLATE_URL = 'https://thedunbar.app/spreadsheet-template.csv';

// Meta "Download Your Information" landing pages (Accounts Center). Opening these in the browser
// starts the export the user later imports as a .zip. These are the same URLs the desktop app uses.
const IG_DYI_URL = 'https://accountscenter.instagram.com/info_and_permissions/dyi/';
const FB_DYI_URL = 'https://accountscenter.facebook.com/info_and_permissions/dyi/';

const DESKTOP_STEPS = [
  'On your Mac, open the Dunbar desktop app.',
  'Pick your sources — Messages and WhatsApp, plus any Instagram or Facebook data archives.',
  'Scan the QR it shows with your iPhone Camera. Keep both devices on the same Wi-Fi.',
];

const META: { target: MetaTarget; name: string; glyph: string; color: string; url: string }[] = [
  { target: 'instagram', name: 'Instagram', glyph: '@', color: '#E1306C', url: IG_DYI_URL },
  { target: 'facebook', name: 'Facebook', glyph: 'f', color: '#1877F2', url: FB_DYI_URL },
];

/**
 * "Connect sources" — the phone-side companion to the Dunbar desktop app. One place to wire up
 * every signal source, grouped into: (1) desktop sync (Messages / WhatsApp / IG-FB done on the
 * Mac, imported by scanning its QR with the system Camera), (2) Instagram / Facebook data archives
 * (request the export, then import the .zip on-device), and (3) Contacts & Calendar.
 *
 * Pure orchestration + guidance: it reuses the existing importers (`startMetaImport`,
 * `startContactsImport`, and the calendar flow on `/onboarding/connect`) rather than adding any new
 * import engine. The desktop QR needs no in-app scanner — iOS Camera opens `dunbar://import?…`,
 * which the `/import` route handles — so this stays OTA-safe (no camera/barcode native module).
 */
export default function ConnectSources() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  // FIRST RUN vs Settings. Only the first-run entry (reached from tips.tsx with
  // `entry: 'onboarding'`) completes onboarding and offers the post-import "See my
  // circles" path; the Settings entry ('settings', or no entry) just dismisses
  // back so a returning user importing more sources is never yanked to Circles.
  const isFirstRun = entry === 'onboarding';

  // First-run only: flips true the first time an import on this screen actually
  // brings people in, which reveals the "See my circles" CTA. Resort itself still
  // runs inside each importer via `notifyImportComplete`; this flag is UI only.
  const [firstRunImported, setFirstRunImported] = useState(false);

  // Complete first-run onboarding and land in Circles (where the guided tour
  // runs), mirroring the legacy `onboarding/connect` finish path: persist
  // `onboarding_complete` so first-run gating (`src/app/index.tsx`) treats the
  // next launch as a returning user, then re-arm the daily nudge.
  const finishOnboarding = async () => {
    await setSetting('onboarding_complete', '1');
    void syncDailyNudgeFromSettings();
    router.replace('/(tabs)/circles');
  };

  // Meta archive import runs off the press handler with progress in a shared store; reflect it on
  // the matching row and toast once on a running→done transition (mirrors onboarding/connect).
  const meta = useMetaImport();
  const prevMetaStatus = useRef(meta.status);
  useEffect(() => {
    const prev = prevMetaStatus.current;
    prevMetaStatus.current = meta.status;
    if (prev === 'running' && meta.status === 'done') {
      // HTML archives (Meta's default) append a non-blocking "re-request JSON" nudge; JSON: none.
      showSuccessToast(metaImportToast(meta));
      if (isFirstRun && meta.imported + meta.updated > 0) setFirstRunImported(true);
    }
  }, [meta, isFirstRun]);

  const metaBusy = (target: MetaTarget) => meta.target === target && meta.status === 'running';
  const metaMessage = (target: MetaTarget): string | undefined => {
    if (meta.target !== target) return undefined;
    if (meta.status === 'running') return `Reading your messages… ${Math.round(meta.fraction * 100)}%`;
    if (meta.status === 'done') {
      const total = meta.imported + meta.updated;
      return total > 0 ? `Sorted ${total} people from your messages` : 'No new people in that file';
    }
    if (meta.status === 'error') return meta.error;
    return undefined;
  };

  // Contacts import + scoring runs in the background; reflect the shared store, and toast on the
  // running→done transition.
  const contacts = useContactsImport();
  const prevContactsStatus = useRef(contacts.status);
  useEffect(() => {
    const prev = prevContactsStatus.current;
    prevContactsStatus.current = contacts.status;
    if (prev === 'running' && contacts.status === 'done') {
      showSuccessToast('Contacts updated');
      if (isFirstRun && contacts.imported > 0) setFirstRunImported(true);
    }
  }, [contacts.status, contacts.imported, isFirstRun]);

  // Spreadsheet (XLS / CSV / Google Sheets) import — merged in from the legacy `onboarding/connect`
  // screen so Connect sources is the single complete hub. Reuses the exact same on-device importer
  // (`importFromFile`) and post-import side effects (`rescoreInBackground` + `notifyImportComplete`)
  // as the old screen — no new import engine. Note: `importFromFile` is native-only (it returns
  // "Not available on this device" on web), which surfaces here as the row message on desktop.
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetMessage, setSheetMessage] = useState<string | undefined>(undefined);
  const importSpreadsheet = async () => {
    setSheetBusy(true);
    const r = await importFromFile();
    setSheetBusy(false);
    if (r.canceled) return;
    if (r.error) {
      setSheetMessage(r.error);
      return;
    }
    const changed = r.count > 0 || (r.updated ?? 0) > 0;
    setSheetMessage(
      r.count > 0
        ? `Imported ${r.count} contacts`
        : (r.updated ?? 0) > 0
          ? `Updated ${r.updated} contacts`
          : 'No new contacts in that file',
    );
    if (changed) {
      rescoreInBackground();
      void notifyImportComplete('spreadsheet', { added: r.count, updated: r.updated ?? 0 });
      if (isFirstRun) setFirstRunImported(true);
    }
  };

  const contactsBusy = contacts.status === 'running';
  const contactsMessage =
    contacts.status === 'running'
      ? `Syncing… ${Math.round(contacts.fraction * 100)}% — you can leave`
      : contacts.status === 'done'
        ? contacts.imported > 0
          ? `Imported ${contacts.imported.toLocaleString()} contacts`
          : 'Contacts updated'
        : contacts.status === 'error'
          ? contacts.unavailable
            ? 'Not available on this device'
            : 'Permission needed — tap to retry'
          : 'Your address book — the people you already know';

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <View style={styles.top}>
          <Eyebrow>Connect sources</Eyebrow>
          <Display style={styles.headline}>
            Bring every conversation into <DisplayEm>one place.</DisplayEm>
          </Display>
          <Body>
            Dunbar reads how often you connect — frequency and last contact only, never the content —
            and it all stays on your device.
          </Body>

          {/* First-run only: once an import brings people in, surface a clear path to Circles.
              Returning users importing from Settings never see this (gated on `isFirstRun`), so
              their navigation isn't hijacked. Resort already ran inside the importer. */}
          {isFirstRun && firstRunImported ? (
            <Pressable
              onPress={() => void finishOnboarding()}
              accessibilityRole="button"
              accessibilityLabel="See my circles"
              style={styles.seeCircles}>
              <View style={styles.seeCirclesText}>
                <Title style={styles.seeCirclesTitle}>Your circles are ready</Title>
                <Muted style={styles.seeCirclesSub}>
                  We sorted the people you just imported. Take a look — you can add more sources
                  anytime.
                </Muted>
              </View>
              <Text style={styles.seeCirclesArrow}>→</Text>
            </Pressable>
          ) : null}

          {/* 1 — Desktop sync (Messages + WhatsApp, and IG/FB if done on the Mac) */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Desktop sync</Eyebrow>
            <Card style={styles.card}>
              <Title style={styles.cardTitle}>Messages &amp; WhatsApp from your Mac</Title>
              <Muted style={styles.cardDesc}>
                The Dunbar desktop app reads your Mac locally and hands the result to this phone over
                Wi-Fi. You can fold in Instagram &amp; Facebook archives there too.
              </Muted>
              <View style={styles.steps}>
                {DESKTOP_STEPS.map((step, i) => (
                  <View key={step} style={styles.step}>
                    <View style={styles.stepNum}>
                      <Body style={styles.stepNumText}>{i + 1}</Body>
                    </View>
                    <Body style={styles.stepBody}>{step}</Body>
                  </View>
                ))}
              </View>
              <Muted style={styles.hint}>
                Scanning uses your iPhone Camera — no extra app. Point it at the QR and tap the
                Dunbar link.
              </Muted>
              <Pressable
                onPress={() => router.push('/onboarding/messages-helper')}
                accessibilityRole="button"
                accessibilityLabel="Prefer the command line? See the Terminal helper"
                hitSlop={6}
                style={styles.textLinkRow}>
                <Text style={styles.textLink}>Prefer the command line? See the Terminal helper →</Text>
              </Pressable>
            </Card>
          </View>

          {/* 2 — Instagram / Facebook data archives */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Instagram &amp; Facebook</Eyebrow>
            {META.map(({ target, name, glyph, color, url }) => (
              <Card key={target} style={styles.card}>
                <View style={styles.rowHeader}>
                  <View style={[styles.glyph, { backgroundColor: color }]}>
                    <Text style={styles.glyphText}>{glyph}</Text>
                  </View>
                  <View style={styles.rowText}>
                    <Title style={styles.rowName}>{name}</Title>
                    <Muted style={styles.rowDesc}>
                      {metaMessage(target) ?? 'Import your data export — message frequency only'}
                    </Muted>
                  </View>
                </View>
                <View style={styles.actions}>
                  <ActionButton
                    label="Request your data"
                    kind="secondary"
                    onPress={() => void Linking.openURL(url)}
                    accessibilityLabel={`Request your ${name} data`}
                  />
                  <ActionButton
                    label="Import the ZIP"
                    kind="primary"
                    busy={metaBusy(target)}
                    onPress={() => startMetaImport(target)}
                    accessibilityLabel={`Import your ${name} ZIP`}
                  />
                </View>
                <Muted style={styles.hint}>
                  In {name}: Download your information → Messages. Choose <Muted style={styles.hintStrong}>JSON</Muted>{' '}
                  format (not HTML) and set the date range to{' '}
                  <Muted style={styles.hintStrong}>All time</Muted> — this gives Dunbar your full
                  history and accurate last-contact dates. It arrives by email in a few hours — then
                  come back and import the .zip.
                </Muted>
              </Card>
            ))}
          </View>

          {/* 3 — Contacts & Calendar */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Contacts &amp; Calendar</Eyebrow>
            <Card style={styles.card}>
              <View style={styles.rowHeader}>
                <View style={[styles.glyph, { backgroundColor: '#C0714B' }]}>
                  <Text style={styles.glyphText}>C</Text>
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Contacts</Title>
                  <Muted style={styles.rowDesc}>{contactsMessage}</Muted>
                </View>
                <ActionButton
                  label="Sync"
                  kind="primary"
                  busy={contactsBusy}
                  onPress={() => startContactsImport()}
                  accessibilityLabel="Sync your contacts"
                />
              </View>
            </Card>
            <Card style={styles.card}>
              <View style={styles.rowHeader}>
                <View style={[styles.glyph, { backgroundColor: '#7C8B6B' }]}>
                  <Text style={styles.glyphText}>Cal</Text>
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Calendar</Title>
                  <Muted style={styles.rowDesc}>iPhone, Google, or Outlook — people you meet with</Muted>
                </View>
                <ActionButton
                  label="Set up"
                  kind="secondary"
                  onPress={() =>
                    router.push({ pathname: '/onboarding/connect', params: { entry: 'settings' } })
                  }
                  accessibilityLabel="Set up calendar connections"
                />
              </View>
            </Card>
          </View>

          {/* 4 — Spreadsheet (XLS / CSV / Google Sheets) */}
          <View style={styles.section}>
            <Eyebrow style={styles.sectionLabel}>Spreadsheet</Eyebrow>
            <Card style={styles.card}>
              <View style={styles.rowHeader}>
                <View style={[styles.glyph, { backgroundColor: '#3F8E7D' }]}>
                  <Text style={styles.glyphText}>XLS</Text>
                </View>
                <View style={styles.rowText}>
                  <Title style={styles.rowName}>Spreadsheet</Title>
                  <Muted style={styles.rowDesc}>
                    {sheetMessage ??
                      'Upload XLS, CSV, or Google Sheets — name, email, phone, birthday, address, notes'}
                    {' ('}
                    <Text
                      accessibilityRole="link"
                      accessibilityLabel="Get our spreadsheet template"
                      style={styles.templateLink}
                      onPress={() => void Linking.openURL(SPREADSHEET_TEMPLATE_URL)}>
                      template
                    </Text>
                    {')'}
                  </Muted>
                </View>
                <ActionButton
                  label="Import"
                  kind="primary"
                  busy={sheetBusy}
                  onPress={() => void importSpreadsheet()}
                  accessibilityLabel="Import a spreadsheet"
                />
              </View>
            </Card>
          </View>

          <View style={styles.notes}>
            <Muted style={styles.note}>Your data stays on your device — you&apos;re in control.</Muted>
          </View>
        </View>

        <View style={styles.footerSpacer} />
      </Screen>

      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.md }]}>
        <Button
          label={isFirstRun ? 'See my circles' : 'Done'}
          onPress={() => {
            if (isFirstRun) void finishOnboarding();
            else router.back();
          }}
        />
      </View>
    </View>
  );
}

function ActionButton({
  label,
  kind,
  busy,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  kind: 'primary' | 'secondary';
  busy?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <Pressable
      onPress={busy ? undefined : onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(busy) }}
      style={[styles.actionPill, kind === 'primary' ? styles.actionPrimary : styles.actionSecondary]}>
      {busy ? (
        <ActivityIndicator size="small" color={kind === 'primary' ? c.white : c.muted} />
      ) : (
        <Text
          style={[
            styles.actionText,
            kind === 'primary' ? styles.actionTextPrimary : styles.actionTextSecondary,
          ]}>
          {label}
        </Text>
      )}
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
    headline: {
      marginTop: Spacing.xs,
    },
    seeCircles: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: Spacing.sm,
      padding: 14,
      borderRadius: Radius.lg,
      backgroundColor: c.sage,
    },
    seeCirclesText: {
      flex: 1,
      gap: 2,
    },
    seeCirclesTitle: {
      fontSize: 15,
      color: c.sageInk,
    },
    seeCirclesSub: {
      fontSize: 12.5,
      lineHeight: 17,
      color: c.sageInk,
    },
    seeCirclesArrow: {
      color: c.sageInk,
      fontSize: 20,
      fontWeight: '700',
    },
    section: {
      marginTop: Spacing.sm,
    },
    sectionLabel: {
      marginBottom: 8,
    },
    card: {
      paddingVertical: 14,
      paddingHorizontal: 14,
      gap: 10,
      marginBottom: 10,
    },
    cardTitle: {
      fontSize: 15,
    },
    cardDesc: {
      fontSize: 12.5,
      lineHeight: 18,
    },
    steps: {
      gap: 12,
      marginTop: 2,
    },
    step: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 11,
    },
    stepNum: {
      width: 24,
      height: 24,
      borderRadius: Radius.pill,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepNumText: {
      color: c.white,
      fontWeight: '700',
      fontSize: 12,
    },
    stepBody: {
      flex: 1,
    },
    hint: {
      fontSize: 12,
      lineHeight: 17,
    },
    hintStrong: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '700',
      color: c.ink,
    },
    textLinkRow: {
      marginTop: 2,
    },
    textLink: {
      color: c.accent,
      fontWeight: '600',
      fontSize: 13,
    },
    rowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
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
    actions: {
      flexDirection: 'row',
      gap: 8,
    },
    actionPill: {
      flex: 1,
      minHeight: 38,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: Radius.pill,
    },
    actionPrimary: {
      backgroundColor: c.accent,
    },
    actionSecondary: {
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    actionText: {
      fontSize: 12.5,
      fontWeight: '600',
    },
    actionTextPrimary: {
      color: c.white,
    },
    actionTextSecondary: {
      color: c.muted,
    },
    notes: {
      gap: Spacing.xs,
      marginTop: Spacing.lg,
    },
    note: {
      fontSize: 13,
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
  });
