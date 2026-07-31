import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Dialog } from '@/components/Dialog';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import {
  type InvitePreview,
  joinSharedCircle,
  previewCircleInvite,
} from '@/lib/shared-circles/invite-link';

/** Where the join screen is in its lifecycle. */
type Phase =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; preview: InvitePreview }
  | { status: 'joining'; preview: InvitePreview }
  | { status: 'joined' };

/**
 * JOIN screen for a SHARED (pooled) circle, opened in-app when someone taps a
 * `https://thedunbar.app/circle-invite/<token>` link (routed here by
 * `+native-intent`). It previews the circle (name + current members) by
 * fetching the invite and verifying the token can unwrap the circle key, then
 * on accept registers this device (participant pubkey + display name), persists
 * the circle locally, and hands off to the pooled display.
 */
export default function CircleInviteJoin() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const token = typeof params.token === 'string' ? params.token : undefined;
  const { name: userName } = useUserDisplayName();

  const [phase, setPhase] = useState<Phase>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!token) {
        setPhase({ status: 'error' });
        return;
      }
      setPhase({ status: 'loading' });
      const preview = await previewCircleInvite(token);
      if (cancelled) return;
      setPhase(preview ? { status: 'ready', preview } : { status: 'error' });
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const accept = async () => {
    if (!token || (phase.status !== 'ready')) return;
    setPhase({ status: 'joining', preview: phase.preview });
    const joined = await joinSharedCircle(token, userName || 'You');
    if (!joined) {
      setPhase({ status: 'error' });
      return;
    }
    setPhase({ status: 'joined' });
    router.replace({ pathname: '/shared-circle/[id]', params: { id: joined.circleId } });
  };

  const preview = phase.status === 'ready' || phase.status === 'joining' ? phase.preview : null;

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Shared circle invite</Eyebrow>

        {phase.status === 'loading' ? (
          <View style={styles.centerCard}>
            <ActivityIndicator color={c.accent} />
            <Muted style={styles.centerText}>Loading the invite…</Muted>
          </View>
        ) : phase.status === 'error' ? (
          <>
            <Display style={styles.headline}>Invite not found</Display>
            <Muted style={styles.subhead}>
              This invite link isn&apos;t active. Ask whoever shared it to send you a new one.
            </Muted>
            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.primaryBtn}>
              <Body style={styles.primaryBtnText}>Close</Body>
            </Pressable>
          </>
        ) : preview ? (
          <>
            <Display style={styles.headline}>
              Join <DisplayEm>{preview.name || 'this circle'}</DisplayEm>.
            </Display>
            <Muted style={styles.subhead}>
              You&apos;ll see the contacts everyone has pooled here and can contribute your own —
              choosing exactly what to share. Everything is end-to-end encrypted; Dunbar can&apos;t
              read it.
            </Muted>

            <View style={styles.membersCard}>
              <Eyebrow style={styles.label}>
                {preview.members.length}{' '}
                {preview.members.length === 1 ? 'member' : 'members'}
              </Eyebrow>
              {preview.members.slice(0, 8).map((m) => (
                <Title key={m.participantId} style={styles.memberName} numberOfLines={1}>
                  {m.displayName || 'Member'}
                  {m.role === 'owner' ? ' · owner' : ''}
                </Title>
              ))}
            </View>

            <Pressable
              onPress={accept}
              disabled={phase.status === 'joining'}
              accessibilityRole="button"
              accessibilityLabel="Join circle"
              style={[styles.primaryBtn, phase.status === 'joining' && styles.btnDisabled]}>
              {phase.status === 'joining' ? (
                <ActivityIndicator color={c.white} />
              ) : (
                <Body style={styles.primaryBtnText}>Join circle</Body>
              )}
            </Pressable>
            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Not now</Body>
            </Pressable>
          </>
        ) : null}
      </Screen>
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <Dialog visible onClose={() => router.back()} fullHeight label="Shared circle invite">
        {content}
      </Dialog>
    );
  }

  return content;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: { flex: 1 },
    content: { gap: 0, paddingTop: Spacing.sm },
    headline: { marginTop: 4 },
    subhead: { marginTop: 10, marginBottom: Spacing.md },
    centerCard: { marginTop: Spacing.xxl, alignItems: 'center', gap: Spacing.md, padding: Spacing.xl },
    centerText: { fontSize: 14 },
    label: { fontSize: 11, marginBottom: 4 },
    membersCard: {
      marginTop: Spacing.md,
      padding: 14,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      gap: 6,
    },
    memberName: { fontSize: 14.5 },
    primaryBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 48,
      marginTop: Spacing.lg,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    btnDisabled: { opacity: 0.45 },
    primaryBtnText: { fontSize: 14, fontWeight: '700', color: c.white },
    secondaryBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 46,
      marginTop: Spacing.sm,
      paddingVertical: 13,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    secondaryBtnText: { fontSize: 14, fontWeight: '700', color: c.ink },
  });
