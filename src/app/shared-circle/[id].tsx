import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  getSharedCircle,
  listSharedCircleContributions,
  listSharedCircleMembers,
  localContribIdOf,
} from '@/data/shared-circles';
import type {
  SharedCircleContributionRow,
  SharedCircleMemberRow,
  SharedCircleRow,
} from '@/data/schema';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { withdrawSharedContribution } from '@/lib/shared-circles/contributions';
import { pullSharedCircles } from '@/lib/shared-circles/scheduler';

/** The screen's loaded view of a shared circle. */
type Loaded = {
  circle: SharedCircleRow | null;
  members: SharedCircleMemberRow[];
  contributions: SharedCircleContributionRow[];
  myParticipantId: string | null;
};

/**
 * POOLED display for a SHARED circle — a dedicated view (deliberately SEPARATE
 * from the normal people/circle assignment; shared contributions are never
 * folded into `people.circle`). Shows the circle's members and the union of
 * everyone's contributed contacts WITH contributor attribution. Your own
 * contributions carry a withdraw affordance (tombstones + syncs a delete).
 */
export default function SharedCircleView() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' ? params.id : undefined;

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Loaded>({
    circle: null,
    members: [],
    contributions: [],
    myParticipantId: null,
  });

  // Pure IO: read the circle + members + contributions + identity. Returns the
  // full view WITHOUT touching state, so callers own when to `setData` (after an
  // await, never synchronously inside an effect).
  const fetchState = useCallback(async (): Promise<Loaded> => {
    if (!id) return { circle: null, members: [], contributions: [], myParticipantId: null };
    const [circle, members, contributions, identity] = await Promise.all([
      getSharedCircle(id),
      listSharedCircleMembers(id),
      listSharedCircleContributions(id),
      getOrCreateParticipantIdentity(),
    ]);
    return { circle, members, contributions, myParticipantId: identity?.participantId ?? null };
  }, [id]);

  const reload = useCallback(async () => {
    const next = await fetchState();
    setData(next);
    setLoading(false);
  }, [fetchState]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const next = await fetchState();
      if (cancelled) return;
      setData(next);
      setLoading(false);
      // Best-effort foreground pull so the pool is fresh when opened; refresh
      // the view after it applies anything. No-op when the relay is dormant.
      await pullSharedCircles();
      if (cancelled) return;
      const after = await fetchState();
      if (!cancelled) setData(after);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [fetchState]);

  const withdraw = async (contribution: SharedCircleContributionRow) => {
    if (!id) return;
    // The stored id is circle-scoped `<circle>:<participantId>:<localContribId>`;
    // withdraw needs the local half (the circle + owner halves are re-derived).
    const localId = localContribIdOf(contribution.id);
    await withdrawSharedContribution(id, localId);
    await reload();
  };

  const memberName = (participantId: string): string => {
    const m = data.members.find((x) => x.participantId === participantId);
    return m?.displayName || 'Member';
  };

  const isMine = (participantId: string) => participantId === data.myParticipantId;

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Shared circle</Eyebrow>

        {loading ? (
          <View style={styles.centerCard}>
            <ActivityIndicator color={c.accent} />
          </View>
        ) : !data.circle ? (
          <>
            <Display style={styles.headline}>Circle not found</Display>
            <Muted style={styles.subhead}>This shared circle isn&apos;t on this device.</Muted>
            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Close</Body>
            </Pressable>
          </>
        ) : (
          <>
            <Display style={styles.headline}>
              <DisplayEm>{data.circle.name}</DisplayEm>
            </Display>
            <Muted style={styles.subhead}>
              A pooled circle — everyone contributes their own contacts. This is separate from your
              own circles; nothing here changes who&apos;s in {data.circle.name} on your device.
            </Muted>

            <View style={styles.membersCard}>
              <Eyebrow style={styles.label}>
                {data.members.length} {data.members.length === 1 ? 'member' : 'members'}
              </Eyebrow>
              <Muted style={styles.membersText}>
                {data.members.map((m) => m.displayName || 'Member').join(' · ') || '—'}
              </Muted>
            </View>

            <Eyebrow style={[styles.label, styles.sectionLabel]}>
              Pooled contacts ({data.contributions.length})
            </Eyebrow>

            {/* Both members can ADD to the pool: contribute your own contacts
                (choosing exactly what to share) via the same consent flow the
                owner used. You'll only ever be able to withdraw the ones you add. */}
            <Pressable
              onPress={() =>
                router.push({
                  pathname: '/share-circle',
                  params: { sharedId: id ?? '', label: data.circle?.name ?? '' },
                })
              }
              accessibilityRole="button"
              accessibilityLabel="Add contacts to this circle"
              style={styles.addBtn}>
              <Body style={styles.addBtnText}>+ Add your contacts</Body>
            </Pressable>

            {data.contributions.length === 0 ? (
              <Muted style={styles.hint}>
                Nothing pooled yet. Contributions from every member appear here.
              </Muted>
            ) : (
              data.contributions.map((contribution) => {
                const mine = isMine(contribution.contributorId);
                return (
                  <View key={contribution.id} style={styles.contribCard}>
                    <View style={styles.contribHeader}>
                      <Title style={styles.contribName} numberOfLines={1}>
                        {contribution.name}
                      </Title>
                      {mine ? (
                        <Pressable
                          onPress={() => withdraw(contribution)}
                          hitSlop={8}
                          accessibilityRole="button"
                          accessibilityLabel={`Withdraw ${contribution.name}`}
                          style={styles.withdrawBtn}>
                          <Body style={styles.withdrawText}>Withdraw</Body>
                        </Pressable>
                      ) : null}
                    </View>
                    {contribution.phone ? (
                      <Muted style={styles.contribDetail}>{contribution.phone}</Muted>
                    ) : null}
                    {contribution.email ? (
                      <Muted style={styles.contribDetail}>{contribution.email}</Muted>
                    ) : null}
                    {contribution.note ? (
                      <Muted style={styles.contribDetail}>{contribution.note}</Muted>
                    ) : null}
                    <Muted style={styles.attribution}>
                      {mine ? 'Shared by you' : `Shared by ${memberName(contribution.contributorId)}`}
                    </Muted>
                  </View>
                );
              })
            )}

            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Done</Body>
            </Pressable>
          </>
        )}
      </Screen>
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Shared circle">
        {content}
      </SidePanel>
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
    hint: { fontSize: 12, color: c.faint, marginTop: 6 },
    centerCard: { marginTop: Spacing.xxl, alignItems: 'center', padding: Spacing.xl },
    label: { fontSize: 11 },
    sectionLabel: { marginTop: Spacing.lg, marginBottom: 4 },
    membersCard: {
      marginTop: Spacing.md,
      padding: 14,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      gap: 6,
    },
    membersText: { fontSize: 13.5, lineHeight: 20 },
    contribCard: {
      marginTop: Spacing.sm,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      gap: 3,
    },
    addBtn: {
      marginTop: Spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
      paddingVertical: 12,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    addBtnText: { fontSize: 14, fontWeight: '700', color: c.ink },
    contribHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    contribName: { flex: 1, fontSize: 15 },
    contribDetail: { fontSize: 13 },
    attribution: { fontSize: 11.5, color: c.faint, marginTop: 4 },
    withdrawBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    withdrawText: { fontSize: 12, fontWeight: '600', color: c.danger },
    secondaryBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 46,
      marginTop: Spacing.lg,
      paddingVertical: 13,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    secondaryBtnText: { fontSize: 14, fontWeight: '700', color: c.ink },
  });
