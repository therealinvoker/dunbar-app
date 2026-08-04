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
  isSharedCircleMappedLocally,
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
  /**
   * True when a `shared_circle_for:<k>` mapping on this device points at this
   * circle id but the local `shared_circles` registry row is absent — the circle
   * IS shared (that mapping is why the "Shared" badge/indicator brought us here),
   * it just hasn't been joined/synced onto THIS device (registry is relay-only).
   * Distinguishes the actionable "not on this device yet" state from a genuinely
   * unknown circle. Only meaningful when `circle` is null.
   */
  mappedLocally: boolean;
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
    mappedLocally: false,
  });

  // Pure IO: read the circle + members + contributions + identity + whether this
  // device has a shared mapping for the id. Returns the full view WITHOUT
  // touching state, so callers own when to `setData` (after an await, never
  // synchronously inside an effect).
  const fetchState = useCallback(async (): Promise<Loaded> => {
    if (!id) {
      return { circle: null, members: [], contributions: [], myParticipantId: null, mappedLocally: false };
    }
    const [circle, members, contributions, identity, mappedLocally] = await Promise.all([
      getSharedCircle(id),
      listSharedCircleMembers(id),
      listSharedCircleContributions(id),
      getOrCreateParticipantIdentity(),
      isSharedCircleMappedLocally(id),
    ]);
    return {
      circle,
      members,
      contributions,
      myParticipantId: identity?.participantId ?? null,
      mappedLocally,
    };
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
          data.mappedLocally ? (
            // SHARED here, but the relay-only registry row hasn't landed on this
            // device — the normal state when the shared status arrived via device
            // sync but this device never JOINED the circle. Degrade to an
            // actionable explanation instead of dead-ending on "Circle not found".
            <>
              <Display style={styles.headline}>Not on this device yet</Display>
              <Muted style={styles.subhead}>
                This circle is shared, but it hasn&apos;t been joined on this device yet. Open its
                invite link on this device to join and see who&apos;s in it and what&apos;s pooled.
              </Muted>
              <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
                <Body style={styles.secondaryBtnText}>Close</Body>
              </Pressable>
            </>
          ) : (
            <>
              <Display style={styles.headline}>Circle not found</Display>
              <Muted style={styles.subhead}>This shared circle isn&apos;t on this device.</Muted>
              <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
                <Body style={styles.secondaryBtnText}>Close</Body>
              </Pressable>
            </>
          )
        ) : (
          <>
            <Display style={styles.headline}>
              <DisplayEm>{data.circle.name}</DisplayEm>
            </Display>
            <Muted style={styles.subhead}>
              A pooled circle — everyone contributes their own contacts. This is separate from your
              own circles; nothing here changes who&apos;s in {data.circle.name} on your device.
            </Muted>

            {/* MEMBERS = the people/devices who've JOINED this pool (participants),
                NOT the contacts you contribute. Kept visually distinct from the
                "Pooled contacts" list below, with a one-line caption, so a solo
                owner sees "1 member (you)" without mistaking it for "only 1 of my
                contacts is shared". */}
            <View style={styles.membersCard}>
              <Eyebrow style={styles.label}>
                {data.members.length} {data.members.length === 1 ? 'member' : 'members'}
              </Eyebrow>
              <Muted style={styles.membersText}>
                {data.members.map((m) => m.displayName || 'Member').join(' · ') || '—'}
              </Muted>
              <Muted style={styles.membersHint}>
                People who&apos;ve joined this shared circle. Contacts you add appear below.
              </Muted>
            </View>

            <Eyebrow style={[styles.label, styles.sectionLabel]}>
              Pooled contacts ({data.contributions.length})
            </Eyebrow>
            <Muted style={styles.hint}>The contacts everyone has contributed to this circle.</Muted>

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
    membersHint: { fontSize: 11.5, color: c.faint, marginTop: 2 },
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
