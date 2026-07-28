import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { startSyncDevicesServer } from '@/lib/db-handoff';
import type { FullDbServerHandle } from '@/lib/full-db-server.native';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * Phase 3 — the PHONE half of two-way "Sync devices". The PRIMARY, recommended flow is the reverse of
 * what this screen serves: the Mac DISPLAYS a QR (Dunbar ▸ Settings ▸ Sync devices) and the phone SCANS
 * it with its Camera, which opens the `dunbar://import?…&mode=syncdevices` deep link on `/import`. This
 * screen leads with those scan instructions.
 *
 * As a fallback (the Mac has no camera, or the phone can't scan), the phone can instead act as a PEER
 * the Mac pulls from: on mount it starts a LAN server that serves the versioned snapshot
 * (`/sync-snapshot.json`) + full DB (`/db.sqlite`) under one token and exposes a copyable
 * `dunbar://import?…&mode=syncdevices` link. That paste-link path lives in a COLLAPSED "Paste link
 * instead" accordion so it doesn't compete with the scan-first primary. After the Mac pulls, merges,
 * and resolves any circle conflicts, it calls back on `/sync-converge`; the server then pulls the Mac's
 * union so THIS phone converges too — both devices end holding the same combined data.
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
  // The paste-link fallback is a disclosure that stays COLLAPSED by default — scanning the Mac's QR is
  // the primary path, so the reverse (phone-shows-a-link) flow only unfolds when the user asks for it.
  const [pasteOpen, setPasteOpen] = useState(false);
  // iOS has no public URL to launch Camera.app; if the best-effort open fails we surface a short hint
  // instead of a dead button (the numbered instructions above are always the reliable path).
  const [cameraHint, setCameraHint] = useState(false);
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

  // Best-effort: try to jump straight to the Camera. There is no public iOS scheme for Camera.app, so
  // this generally only succeeds on Android — on failure we reveal the fallback hint rather than a
  // silent no-op, and the on-screen steps remain the reliable way to scan.
  const openCamera = useCallback(async () => {
    try {
      await Linking.openURL('camera://');
    } catch {
      setCameraHint(true);
    }
  }, []);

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
            On your Mac, open Dunbar ▸ Settings ▸ Sync devices and use the panel there.
          </Body>
        </View>
        <Button label="Done" onPress={done} />
      </Screen>
    );
  }

  return (
    <Screen scroll contentStyle={styles.content}>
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
              Scan the QR on your <DisplayEm>Mac.</DisplayEm>
            </Display>
            <Body style={styles.body}>
              On your Mac, open Dunbar ▸ Settings ▸ Sync devices to show the QR code. Point this
              phone&apos;s Camera at it — Dunbar opens and combines both devices. Nothing is deleted or
              duplicated; you&apos;ll only be asked which circle to keep if the two disagree.
            </Body>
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
          <Button label="Open Camera" onPress={openCamera} />
          {cameraHint ? (
            <Muted style={styles.cameraHint}>
              Open your Camera app and point it at the QR on your Mac.
            </Muted>
          ) : null}

          {/* Collapsed-by-default disclosure for the reverse (phone-shows-a-link) fallback. */}
          <View style={styles.disclosure}>
            <Pressable
              onPress={() => setPasteOpen((open) => !open)}
              accessibilityRole="button"
              accessibilityState={{ expanded: pasteOpen }}
              accessibilityLabel="Paste link instead"
              hitSlop={8}
              style={styles.disclosureHeader}>
              <Muted style={styles.disclosureTitle}>Paste link instead</Muted>
              <Muted style={styles.disclosureChevron}>{pasteOpen ? '▾' : '▸'}</Muted>
            </Pressable>
            {pasteOpen ? (
              <View style={styles.disclosureBody}>
                <Body style={styles.disclosureIntro}>
                  No camera on your Mac? Copy this link, then on your Mac open Dunbar ▸ Settings ▸ Sync
                  devices ▸ No camera? and paste it there.
                </Body>
                <View style={styles.linkBox}>
                  <Muted style={styles.linkText} selectable numberOfLines={2}>
                    {phase.link}
                  </Muted>
                </View>
                <Button label={copied ? 'Copied ✓' : 'Copy link'} variant="outline" onPress={copy} />
                <Button label="Share…" variant="ghost" onPress={share} />
              </View>
            ) : null}
          </View>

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
    cameraHint: {
      textAlign: 'center',
      paddingHorizontal: Spacing.md,
    },
    disclosure: {
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    disclosureHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.md,
      paddingVertical: 12,
    },
    disclosureTitle: {
      fontSize: 14,
      fontWeight: '600',
    },
    disclosureChevron: {
      fontSize: 14,
    },
    disclosureBody: {
      paddingHorizontal: Spacing.md,
      paddingBottom: Spacing.md,
      gap: Spacing.sm,
    },
    disclosureIntro: {
      fontSize: 13,
    },
    linkBox: {
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.bg,
      alignSelf: 'stretch',
    },
    linkText: {
      fontSize: 13,
      textAlign: 'center',
    },
  });
