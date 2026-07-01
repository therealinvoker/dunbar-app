import { useRouter } from 'expo-router';
import { memo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { CircleColors, type Palette, Radius, Spacing } from '@/constants/theme';
import {
  mergeAllDuplicateCandidates,
  mergeAllSuggestedCandidates,
  mergePeople,
  type DuplicateCandidate,
  type DuplicateCluster,
} from '@/data/repository';
import { useDuplicateCandidates } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

const SNACKBAR_MS = 4000;

export default function Duplicates() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const { clusters, loading } = useDuplicateCandidates();
  const highClusters = clusters.filter((cl) => cl.confidence === 'high');
  const lowClusters = clusters.filter((cl) => cl.confidence === 'low');

  // Only surface the friendly empty state once the computation has genuinely
  // finished with zero results. While computing (initial load or a post-merge
  // recompute), show a loading affordance / keep existing content instead of
  // flashing "No duplicates".
  const isComputing = loading && clusters.length === 0;
  const isEmpty = !loading && clusters.length === 0;

  const [pending, setPending] = useState<DuplicateCluster | null>(null);
  const [mergeAllPending, setMergeAllPending] = useState(false);
  const [mergeSuggestedPending, setMergeSuggestedPending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const survivorName = (cluster: DuplicateCluster) =>
    cluster.people.find((p) => p.survivor)?.name ?? cluster.name;

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), SNACKBAR_MS);
  };

  const confirmMerge = async () => {
    const cluster = pending;
    setPending(null);
    if (!cluster) return;
    const kept = survivorName(cluster);
    const absorbed = cluster.people.length - 1;
    await mergePeople(cluster.people.map((p) => p.id));
    showToast(`Merged ${absorbed} ${absorbed === 1 ? 'record' : 'records'} into ${kept}`);
  };

  const confirmMergeAll = async () => {
    setMergeAllPending(false);
    const merged = await mergeAllDuplicateCandidates();
    if (merged > 0) {
      showToast(`Merged ${merged} ${merged === 1 ? 'group' : 'groups'}`);
    }
  };

  const confirmMergeSuggested = async () => {
    setMergeSuggestedPending(false);
    const merged = await mergeAllSuggestedCandidates();
    if (merged > 0) {
      showToast(`Merged ${merged} suggested ${merged === 1 ? 'group' : 'groups'}`);
    }
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.close}>
          <Body style={styles.closeText}>‹ Close</Body>
        </Pressable>

        <Eyebrow>Tidy up</Eyebrow>
        <Display style={styles.headline}>
          {isComputing ? (
            <>
              Finding <DisplayEm>duplicates…</DisplayEm>
            </>
          ) : clusters.length === 0 ? (
            <>
              No duplicates to <DisplayEm>review</DisplayEm>.
            </>
          ) : (
            <>
              {clusters.length} possible {clusters.length === 1 ? 'duplicate' : 'duplicates'} to{' '}
              <DisplayEm>review</DisplayEm>.
            </>
          )}
        </Display>
        <Muted style={styles.subhead}>
          People who might be the same person that we couldn&apos;t confidently merge on their own.
          Combine any real duplicates — we&apos;ll keep every detail and reach-out from each.
        </Muted>

        {isComputing ? (
          <Card style={styles.loadingCard}>
            <ActivityIndicator color={c.accent} />
            <Muted style={styles.loadingText}>Finding duplicates…</Muted>
          </Card>
        ) : isEmpty ? (
          <Card style={styles.emptyCard}>
            <Muted style={styles.emptyText}>
              Nothing to merge right now. We automatically combine high-confidence matches as you
              import — anything unclear shows up here for you to decide.
            </Muted>
          </Card>
        ) : (
          <>
            {highClusters.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Title style={styles.sectionTitle}>Confident matches</Title>
                  <Muted style={styles.sectionCount}>{highClusters.length}</Muted>
                </View>
                <Muted style={styles.sectionSub}>
                  Same name, left for you to confirm. Safe to merge together in one step.
                </Muted>

                <Pressable
                  onPress={() => setMergeAllPending(true)}
                  style={styles.mergeAllBtn}
                  accessibilityRole="button">
                  <Body style={styles.mergeAllBtnText}>
                    Merge all ({highClusters.length}{' '}
                    {highClusters.length === 1 ? 'group' : 'groups'})
                  </Body>
                </Pressable>

                <View style={styles.cards}>
                  {highClusters.map((cluster) => (
                    <ClusterCard
                      key={cluster.key}
                      cluster={cluster}
                      onMerge={() => setPending(cluster)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {lowClusters.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Title style={styles.sectionTitle}>Suggested — review each</Title>
                  <Muted style={styles.sectionCount}>{lowClusters.length}</Muted>
                </View>
                <Muted style={styles.sectionSub}>
                  Lower-confidence possible matches — like a calendar name next to a saved contact.
                  We won&apos;t merge these for you. Check each one and merge only if it&apos;s really
                  the same person.
                </Muted>

                <Pressable
                  onPress={() => setMergeSuggestedPending(true)}
                  style={styles.mergeSuggestedBtn}
                  accessibilityRole="button">
                  <Body style={styles.mergeSuggestedBtnText}>
                    Merge all suggested ({lowClusters.length})
                  </Body>
                </Pressable>

                <View style={styles.cards}>
                  {lowClusters.map((cluster) => (
                    <ClusterCard
                      key={cluster.key}
                      cluster={cluster}
                      onMerge={() => setPending(cluster)}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </>
        )}
      </Screen>

      <ConfirmDialog
        visible={pending !== null}
        title="Merge these contacts?"
        message={
          pending
            ? `We'll keep ${survivorName(pending)} and fold the other ${
                pending.people.length - 1
              } into it — phone, email, photo, history and counts are all preserved. This can't be undone.`
            : undefined
        }
        confirmLabel="Merge"
        cancelLabel="Cancel"
        destructive
        onConfirm={confirmMerge}
        onCancel={() => setPending(null)}
      />

      <ConfirmDialog
        visible={mergeAllPending}
        title={`Merge all ${highClusters.length} ${highClusters.length === 1 ? 'group' : 'groups'}?`}
        message={
          `We'll merge every high-confidence duplicate group into a single contact each — keeping ` +
          `the strongest record in each and folding in every phone, email, photo, history and ` +
          `count. Low-confidence suggestions are left for you to review one by one. This can't be ` +
          `undone.`
        }
        confirmLabel="Merge all"
        cancelLabel="Cancel"
        destructive
        onConfirm={confirmMergeAll}
        onCancel={() => setMergeAllPending(false)}
      />

      <ConfirmDialog
        visible={mergeSuggestedPending}
        title={`Merge all ${lowClusters.length} suggested ${
          lowClusters.length === 1 ? 'match' : 'matches'
        }?`}
        message={
          `These are lower-confidence possible matches — some may be different people. Merging all ` +
          `of them at once can combine contacts that aren't actually the same, and this can't be ` +
          `undone. We recommend reviewing each instead.`
        }
        confirmLabel="Merge all anyway"
        cancelLabel="Cancel"
        destructive
        onConfirm={confirmMergeSuggested}
        onCancel={() => setMergeSuggestedPending(false)}
      />

      {toast ? (
        <View style={styles.snackbar}>
          <Body style={styles.snackbarText} numberOfLines={2}>
            {toast}
          </Body>
        </View>
      ) : null}
    </View>
  );
}

type ClusterProps = {
  cluster: DuplicateCluster;
  onMerge: () => void;
};

const ClusterCard = memo(function ClusterCard({ cluster, onMerge }: ClusterProps) {
  const styles = useThemedStyles(makeStyles);
  const isLow = cluster.confidence === 'low';

  return (
    <Card style={[styles.cluster, isLow && styles.clusterLow]}>
      <View style={styles.clusterHeader}>
        <Title style={styles.clusterName} numberOfLines={1}>
          {cluster.name}
        </Title>
        {isLow ? (
          <View style={styles.possibleBadge}>
            <Body style={styles.possibleBadgeText}>Possible match</Body>
          </View>
        ) : null}
        <Muted style={styles.clusterCount}>{cluster.people.length} records</Muted>
      </View>

      {isLow ? (
        <Muted style={styles.lowHint}>Not sure these are the same person — review carefully.</Muted>
      ) : null}

      <View style={styles.people}>
        {cluster.people.map((p) => (
          <CandidateRow key={p.id} person={p} />
        ))}
      </View>

      <Pressable onPress={onMerge} style={styles.mergeBtn}>
        <Body style={styles.mergeBtnText}>Merge into one</Body>
      </Pressable>
    </Card>
  );
});

const CandidateRow = memo(function CandidateRow({ person }: { person: DuplicateCandidate }) {
  const styles = useThemedStyles(makeStyles);

  const facts: string[] = [];
  facts.push(CircleColors[person.circle].label);
  if (person.messageCount > 0) facts.push(`${person.messageCount} msgs`);
  if (person.emailCount > 0) facts.push(`${person.emailCount} emails`);
  facts.push(person.source);
  const detail = person.email || person.phone;

  return (
    <View style={styles.personRow}>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={34} />
      <View style={styles.personText}>
        <View style={styles.personNameRow}>
          <Title style={styles.personName} numberOfLines={1}>
            {person.name}
          </Title>
          {person.survivor ? (
            <View style={styles.keepBadge}>
              <Body style={styles.keepBadgeText}>Kept</Body>
            </View>
          ) : null}
          {person.circleLocked ? (
            <View style={styles.lockBadge}>
              <Body style={styles.lockBadgeText}>Locked</Body>
            </View>
          ) : null}
        </View>
        {detail ? (
          <Muted style={styles.personDetail} numberOfLines={1}>
            {detail}
          </Muted>
        ) : null}
        <Muted style={styles.personFacts} numberOfLines={1}>
          {facts.join(' · ')}
        </Muted>
      </View>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    close: {
      alignSelf: 'flex-start',
      marginLeft: -Spacing.xs,
      marginBottom: Spacing.md,
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.xs,
    },
    closeText: {
      color: c.muted,
      fontSize: 15,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    emptyCard: {
      marginTop: Spacing.sm,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    loadingCard: {
      marginTop: Spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
    },
    loadingText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    section: {
      marginBottom: Spacing.xl,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 8,
    },
    sectionTitle: {
      fontSize: 16,
    },
    sectionCount: {
      fontSize: 13,
      color: c.faint,
    },
    sectionSub: {
      marginTop: 4,
      marginBottom: Spacing.md,
      fontSize: 12.5,
      lineHeight: 18,
      color: c.muted,
    },
    mergeAllBtn: {
      alignItems: 'center',
      paddingVertical: 13,
      marginBottom: Spacing.md,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    mergeAllBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    mergeSuggestedBtn: {
      alignItems: 'center',
      paddingVertical: 12,
      marginBottom: Spacing.md,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.accent,
      borderStyle: 'dashed',
      backgroundColor: c.surface,
    },
    mergeSuggestedBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.accent,
    },
    cards: {
      gap: 12,
    },
    cluster: {
      gap: 12,
      paddingVertical: 14,
      paddingHorizontal: 14,
    },
    clusterLow: {
      backgroundColor: c.surfaceAlt,
      borderWidth: 1,
      borderColor: c.border,
      borderStyle: 'dashed',
    },
    possibleBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.surface,
    },
    possibleBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.muted,
    },
    lowHint: {
      fontSize: 12,
      color: c.faint,
      marginTop: -4,
    },
    clusterHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    clusterName: {
      flex: 1,
      fontSize: 15,
    },
    clusterCount: {
      fontSize: 12,
      color: c.faint,
    },
    people: {
      gap: 12,
    },
    personRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    personText: {
      flex: 1,
      gap: 2,
    },
    personNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    personName: {
      flexShrink: 1,
      fontSize: 14,
    },
    keepBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    keepBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.accent,
    },
    lockBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
    },
    lockBadgeText: {
      fontSize: 9.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: c.muted,
    },
    personDetail: {
      fontSize: 12,
    },
    personFacts: {
      fontSize: 11,
      color: c.faint,
    },
    mergeBtn: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    mergeBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    snackbar: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      bottom: 40,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    snackbarText: {
      flex: 1,
      color: c.bg,
      fontSize: 13.5,
    },
  });
