import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { ingestFullDbFromLan } from '@/lib/db-handoff';
import { importMessagesFromMac } from '@/lib/messages-handoff';

type Phase =
  | { status: 'confirm-fulldb' }
  | { status: 'connecting' }
  | { status: 'done'; added: number; updated: number }
  | { status: 'done-fulldb' }
  | { status: 'error'; message: string };

function resultMessage(added: number, updated: number): string {
  if (added > 0) return `Imported ${added} ${added === 1 ? 'person' : 'people'} from Messages`;
  if (updated > 0) return `Updated ${updated} ${updated === 1 ? 'person' : 'people'}`;
  return 'No new people in that export';
}

/**
 * Deep-link target for `dunbar://import?host=…&port=…&token=…` (expo-router
 * auto-registers it as `/import`). Fetches the CSV the Mac helper is serving on
 * the LAN and imports it; all heavy lifting lives in `messages-handoff.ts`.
 */
export default function ImportFromMac() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const { host, port, token, mode } = useLocalSearchParams<{
    host?: string;
    port?: string;
    token?: string;
    mode?: string;
  }>();

  const isFullDb = mode === 'fulldb';
  // Full-DB mirror OVERWRITES everything on this phone (contacts, circles, notes, touchpoints), so it
  // must NOT run automatically on a scan — it starts on an explicit destructive confirmation. The safe
  // routine message/CSV import (the default) still runs immediately on mount.
  const [phase, setPhase] = useState<Phase>(
    isFullDb ? { status: 'confirm-fulldb' } : { status: 'connecting' },
  );

  // Single-use helper: run the message import exactly once per mount even if the router re-renders
  // with the same params. Full-DB never auto-runs here (see `runFullDbMirror`).
  const started = useRef(false);
  useEffect(() => {
    if (isFullDb) return;
    if (started.current) return;
    started.current = true;
    let active = true;
    (async () => {
      try {
        const { added, updated } = await importMessagesFromMac({ host, port, token });
        if (active) setPhase({ status: 'done', added, updated });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong importing from your Mac.';
        if (active) setPhase({ status: 'error', message });
      }
    })();
    return () => {
      active = false;
    };
  }, [host, port, token, isFullDb]);

  // Kick off the destructive full-DB overwrite, only after the user explicitly confirms. Runs at most
  // once. The reload restarts the JS bundle (reopening the DB + re-running migrations), so code after
  // `ingestFullDbFromLan` rarely runs — set an interim state in case the reload is deferred/injected.
  const started_fulldb = useRef(false);
  const runFullDbMirror = () => {
    if (started_fulldb.current) return;
    started_fulldb.current = true;
    setPhase({ status: 'connecting' });
    (async () => {
      try {
        await ingestFullDbFromLan({ host: host ?? '', port: port ?? '', token: token ?? '' });
        setPhase({ status: 'done-fulldb' });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong mirroring the database.';
        setPhase({ status: 'error', message });
      }
    })();
  };

  // Dismiss reliably in both launch modes: when opened via deep link while the
  // app is already running there's history to pop; when the deep link cold-starts
  // the app the stack only holds this route, so fall back to entering the tabs.
  const done = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/today');
    }
  };

  return (
    <Screen scroll={false} contentStyle={styles.content}>
      <View style={styles.top}>
        {phase.status === 'confirm-fulldb' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Full database</Eyebrow>
            <Display style={styles.headline}>
              Replace <DisplayEm>everything</DisplayEm> on this phone?
            </Display>
            <Body style={styles.body}>
              This ERASES the contacts, circles, notes, and touchpoints on this phone and replaces them
              with the other device&apos;s database. There&apos;s no undo. To just add people from a
              source, use a regular import instead.
            </Body>
          </View>
        ) : phase.status === 'connecting' ? (
          <>
            <ActivityIndicator size="large" color={c.accent} />
            <View style={styles.copy}>
              <Eyebrow>{mode === 'fulldb' ? 'Full database' : 'Messaging and Social'}</Eyebrow>
              <Display style={styles.headline}>
                {mode === 'fulldb' ? (
                  <>
                    Mirroring your <DisplayEm>database.</DisplayEm>
                  </>
                ) : (
                  <>
                    Importing from your <DisplayEm>Mac.</DisplayEm>
                  </>
                )}
              </Display>
              <Body style={styles.body}>
                {mode === 'fulldb'
                  ? 'Pulling the full Dunbar database over your Wi-Fi and reloading — this replaces the data on this device.'
                  : 'Connecting to the helper on your Wi-Fi and reading your Messages export…'}
              </Body>
            </View>
          </>
        ) : phase.status === 'done-fulldb' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Full database</Eyebrow>
            <Display style={styles.headline}>Database mirrored</Display>
            <Body style={styles.body}>
              This device now mirrors the full database — circles, notes, touchpoints, and settings.
            </Body>
          </View>
        ) : phase.status === 'done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Messaging and Social</Eyebrow>
            <Display style={styles.headline}>
              {resultMessage(phase.added, phase.updated)}
            </Display>
            <Body style={styles.body}>
              These signals fold into your circles — frequency and last-contacted only, never the
              message text.
            </Body>
          </View>
        ) : (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Couldn&apos;t import</Eyebrow>
            <Display style={styles.headline}>
              Something went <DisplayEm>wrong.</DisplayEm>
            </Display>
            <Body style={styles.body}>{phase.message}</Body>
          </View>
        )}
      </View>

      {phase.status === 'confirm-fulldb' ? (
        <View style={styles.actions}>
          <Button label="Replace all data on this phone" onPress={runFullDbMirror} />
          <Button label="Cancel" variant="ghost" onPress={done} />
        </View>
      ) : phase.status !== 'connecting' ? (
        <Button label="Done" onPress={done} />
      ) : null}
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      flexGrow: 1,
      justifyContent: 'space-between',
      paddingVertical: Spacing.xxl,
    },
    top: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.xl,
    },
    actions: {
      gap: Spacing.sm,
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
