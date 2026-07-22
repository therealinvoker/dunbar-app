import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Share, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { startSyncDevicesServer } from '@/lib/db-handoff';
import type { FullDbServerHandle } from '@/lib/full-db-server.native';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * Phase 3 — the PHONE half of two-way "Sync devices". This screen makes the phone a PEER the Mac can
 * pull from: it starts a single-use LAN server that serves the versioned snapshot (`/sync-snapshot.json`)
 * + full DB (`/db.sqlite`) under one one-time token, and shows a copyable `dunbar://import?…&mode=syncdevices`
 * link (the Mac has no camera, so it PASTES the link into its Sync devices box). After the Mac pulls,
 * merges, and resolves any circle conflicts, it calls back on `/sync-converge`; the server then pulls
 * the Mac's union so THIS phone converges too — leaving both devices holding the same combined data
 * from a single handshake.
 *
 * NOT OTA-SAFE / native-only: the LAN server needs `react-native-tcp-socket` + `expo-network`, so it
 * requires a dev client / EAS build and is a no-op on web (the desktop uses its own Connect & Sync
 * overlay instead).
 */
type Phase =
  | { status: 'starting' }
  | { status: 'serving'; link: string }
  | { status: 'converging' }
  | { status: 'done' }
  | { status: 'error'; message: string };

export default function SyncDevicesServer() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ status: 'starting' });
  const [copied, setCopied] = useState(false);
  const serverRef = useRef<FullDbServerHandle | null>(null);
  const started = useRef(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web' || started.current) return;
    started.current = true;
    let active = true;
    (async () => {
      try {
        const handle = await startSyncDevicesServer({
          // The Mac finished merging and asked us to pull its union back (the closed-loop return hop).
          onConverged: () => active && setPhase({ status: 'done' }),
          onConvergeError: () =>
            active &&
            setPhase({
              status: 'error',
              message: 'Combined on the other device, but pulling it back here failed. Try Sync devices again.',
            }),
        });
        serverRef.current = handle;
        if (!active) {
          handle.stop();
          return;
        }
        if (!handle.deepLink) {
          setPhase({
            status: 'error',
            message: "Couldn't find this phone on the Wi-Fi. Make sure Wi-Fi is on and try again.",
          });
          return;
        }
        setPhase({ status: 'serving', link: handle.deepLink });
      } catch {
        if (active) {
          setPhase({
            status: 'error',
            message: 'Sync devices needs the latest app build on this phone (a dev client / TestFlight build).',
          });
        }
      }
    })();
    return () => {
      active = false;
      if (copyTimer.current) clearTimeout(copyTimer.current);
      try {
        serverRef.current?.stop();
      } catch {
        // already stopped
      }
    };
  }, []);

  const link = phase.status === 'serving' ? phase.link : null;

  const copy = useCallback(async () => {
    if (!link) return;
    await Clipboard.setStringAsync(link);
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  }, [link]);

  const share = useCallback(async () => {
    if (!link) return;
    try {
      await Share.share({ message: link });
    } catch {
      // user dismissed the share sheet
    }
  }, [link]);

  const done = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/settings');
  };

  if (Platform.OS === 'web') {
    return (
      <Screen contentStyle={styles.content}>
        <View style={styles.copy}>
          <Eyebrow>Sync devices</Eyebrow>
          <Display style={styles.headline}>Use the desktop panel</Display>
          <Body style={styles.body}>
            On your Mac, open Connect &amp; Sync and use the Sync devices panel there.
          </Body>
        </View>
        <Button label="Done" onPress={done} />
      </Screen>
    );
  }

  return (
    <Screen scroll={false} contentStyle={styles.content}>
      <View style={styles.top}>
        {phase.status === 'starting' ? (
          <>
            <ActivityIndicator size="large" color={c.accent} />
            <View style={styles.copy}>
              <Eyebrow>Sync devices</Eyebrow>
              <Display style={styles.headline}>Getting ready…</Display>
            </View>
          </>
        ) : phase.status === 'serving' ? (
          <View style={styles.copy}>
            <Eyebrow>Sync devices</Eyebrow>
            <Display style={styles.headline}>
              Combine this phone with your <DisplayEm>Mac.</DisplayEm>
            </Display>
            <Body style={styles.body}>
              On your Mac, open Connect &amp; Sync ▸ Sync devices and paste this link. Nothing is deleted
              or duplicated — you&apos;ll only be asked which circle to keep if the two disagree.
            </Body>
            <View style={styles.linkBox}>
              <Muted style={styles.linkText} selectable numberOfLines={2}>
                {phase.link}
              </Muted>
            </View>
          </View>
        ) : phase.status === 'converging' ? (
          <>
            <ActivityIndicator size="large" color={c.accent} />
            <View style={styles.copy}>
              <Eyebrow>Sync devices</Eyebrow>
              <Display style={styles.headline}>Combining…</Display>
            </View>
          </>
        ) : phase.status === 'done' ? (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.sage }]}>
              <Display style={styles.badgeMark}>✓</Display>
            </View>
            <Eyebrow>Sync devices</Eyebrow>
            <Display style={styles.headline}>Both devices combined</Display>
            <Body style={styles.body}>
              This phone and your Mac now hold the same combined data.
            </Body>
          </View>
        ) : (
          <View style={styles.copy}>
            <View style={[styles.badge, { backgroundColor: c.accent }]}>
              <Display style={styles.badgeMark}>!</Display>
            </View>
            <Eyebrow>Sync devices</Eyebrow>
            <Display style={styles.headline}>
              Couldn&apos;t <DisplayEm>sync.</DisplayEm>
            </Display>
            <Body style={styles.body}>{phase.message}</Body>
          </View>
        )}
      </View>

      {phase.status === 'serving' ? (
        <View style={styles.actions}>
          <Button label={copied ? 'Copied ✓' : 'Copy link'} onPress={copy} />
          <Button label="Share…" variant="outline" onPress={share} />
          <Button label="Cancel" variant="ghost" onPress={done} />
        </View>
      ) : phase.status === 'starting' || phase.status === 'converging' ? null : (
        <Button label="Done" onPress={done} />
      )}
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
    linkBox: {
      marginTop: Spacing.md,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      alignSelf: 'stretch',
    },
    linkText: {
      fontSize: 13,
      textAlign: 'center',
    },
  });
