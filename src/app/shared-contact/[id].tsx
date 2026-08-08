import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  listSharedCircleContributions,
  listSharedCircleEvictions,
  listSharedCircleMembers,
  localContribIdOf,
} from '@/data/shared-circles';
import type { SharedCircleContributionRow } from '@/data/schema';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  evictSharedContribution,
  isContributionEvicted,
  latestEvictionFor,
} from '@/lib/shared-circles/evictions';

/**
 * READ-ONLY view of ONE pooled shared-circle contribution — opened by tapping a
 * PEER's pooled card on the concentric board (the local user's own pooled cards
 * open their normal `/person/[id]` profile instead). It shows ONLY the fields a
 * contribution ever carries — name, phone, email, note and the shared avatar —
 * and DELIBERATELY renders NO conversations / touchpoints: those are private
 * local data that are never pooled or shared, so there is nothing to show and
 * nowhere to accidentally leak them.
 *
 * READ-ONLY refers to the contact's DETAILS — only its contributor can edit
 * those. It is not read-only about POOL MEMBERSHIP: any member may remove a
 * contact from the shared pool, and this screen is where that happens for a
 * peer's contribution (the board's drag-out is the same action, and withdrawing
 * your OWN contribution is unchanged). Removal writes an EVICTION — this
 * participant's own row naming the contribution — so the contributor's copy of
 * the person, and their contribution row itself, are never touched. See
 * `lib/shared-circles/evictions.ts`.
 *
 * The route id is the circle-scoped contribution id
 * `<sharedCircleId>:<participantId>:<localContribId>`; the shared-circle id is
 * the leading colon-free segment (a base62 token), so we can resolve the row
 * without extra params. Never shows the pooled-circle "Circle not found" error:
 * this is a contact tap, not a circle tap.
 */
export default function SharedContactView() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' ? params.id : undefined;
  // The shared-circle id is everything before the first colon (base62, no colon);
  // the rest is `<participantId>:<localContribId>`.
  const sharedCircleId = id ? id.slice(0, id.indexOf(':')) : '';

  const [loading, setLoading] = useState(true);
  const [contribution, setContribution] = useState<SharedCircleContributionRow | null>(null);
  const [sharedBy, setSharedBy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Who removed this contact from the pool before its contributor re-added it,
  // or null when it has never been removed. Shown as a small line under the
  // attribution so a resurrected contact isn't a mystery to anyone looking at it.
  const [priorRemovalBy, setPriorRemovalBy] = useState<string | null>(null);
  // The WIRE id `<contributorParticipantId>:<localContribId>` — what an eviction
  // targets. The route id is the circle-SCOPED row id, which is not the same
  // thing and must never be sent as the target.
  const wireId = contribution
    ? `${contribution.contributorId}:${localContribIdOf(contribution.id)}`
    : '';

  const load = useCallback(async () => {
    if (!id || !sharedCircleId) {
      setContribution(null);
      setLoading(false);
      return;
    }
    const [rows, members, evictions] = await Promise.all([
      listSharedCircleContributions(sharedCircleId),
      listSharedCircleMembers(sharedCircleId),
      listSharedCircleEvictions(sharedCircleId),
    ]);
    const found = rows.find((r) => r.id === id) ?? null;
    // Apply the SAME visibility subtraction the board's roster does: an evicted
    // contribution is out of the pool, so this screen shows "no longer in the
    // pool" rather than a card for a contact nobody else can see.
    const facts = found
      ? { wireId: `${found.contributorId}:${localContribIdOf(found.id)}`, reAddedAt: found.reAddedAt }
      : null;
    const row = facts && isContributionEvicted(facts, evictions) ? null : found;
    const nameOf = (participantId: string): string =>
      members.find((m) => m.participantId === participantId)?.displayName || 'a member';
    setContribution(row);
    setSharedBy(row ? nameOf(row.contributorId) : null);
    const priorRemoval = facts && row ? latestEvictionFor(facts, evictions) : null;
    setPriorRemovalBy(priorRemoval ? nameOf(priorRemoval.contributorId) : null);
    setLoading(false);
  }, [id, sharedCircleId]);

  const removeFromPool = useCallback(async () => {
    if (!sharedCircleId || !wireId) return;
    setConfirmRemove(false);
    setRemoving(true);
    try {
      await evictSharedContribution(sharedCircleId, wireId);
    } catch (err) {
      console.error('Failed to remove a contact from a shared circle', err);
    }
    setRemoving(false);
    router.back();
  }, [router, sharedCircleId, wireId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await load();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const initials = contribution ? contactInitials(contribution.name) : '';

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Shared contact</Eyebrow>

        {loading ? (
          <View style={styles.centerCard}>
            <ActivityIndicator color={c.accent} />
          </View>
        ) : !contribution ? (
          <>
            <Display style={styles.headline}>Contact unavailable</Display>
            <Muted style={styles.subhead}>
              This shared contact is no longer in the pool on this device.
            </Muted>
            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Close</Body>
            </Pressable>
          </>
        ) : (
          <>
            <View style={styles.identity}>
              <Avatar
                id={contribution.id}
                initials={initials}
                size={72}
                photoUri={contribution.photoThumb ?? undefined}
              />
              <Title style={styles.name} numberOfLines={2}>
                {contribution.name}
              </Title>
              <Muted style={styles.attribution}>Shared by {sharedBy}</Muted>
              {priorRemovalBy ? (
                <Muted style={styles.attribution}>
                  Removed from this circle by {priorRemovalBy}, then shared again by {sharedBy}.
                </Muted>
              ) : null}
            </View>

            {/* Only the shared fields — never a Conversations section (conversations
                and touchpoints are private local data and are never pooled). */}
            <View style={styles.detailsCard}>
              {contribution.phone ? (
                <DetailRow styles={styles} label="Phone" value={contribution.phone} />
              ) : null}
              {contribution.email ? (
                <DetailRow styles={styles} label="Email" value={contribution.email} />
              ) : null}
              {contribution.note ? (
                <DetailRow styles={styles} label="Note" value={contribution.note} />
              ) : null}
              {!contribution.phone && !contribution.email && !contribution.note ? (
                <Muted style={styles.hint}>No other details were shared.</Muted>
              ) : null}
            </View>

            <Muted style={styles.footnote}>
              This is a read-only shared contact. Your own conversations and reminders aren&apos;t
              part of what&apos;s shared.
            </Muted>

            {/* Any member may take a contact back out of the pool — the same
                action as dragging a pooled card off its column, and the peer
                counterpart of withdrawing your own contribution. */}
            <Pressable
              onPress={() => setConfirmRemove(true)}
              disabled={removing}
              accessibilityRole="button"
              accessibilityLabel="Remove from this shared circle"
              style={[styles.secondaryBtn, styles.dangerBtn, removing && styles.btnDisabled]}
            >
              <Body style={styles.dangerBtnText}>Remove from this shared circle</Body>
            </Pressable>

            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Done</Body>
            </Pressable>
          </>
        )}
      </Screen>

      <ConfirmDialog
        visible={confirmRemove}
        title="Remove from this shared circle?"
        message={removeFromPoolMessage(contribution?.name ?? 'This contact', sharedBy ?? 'a member')}
        confirmLabel="Remove"
        destructive
        onConfirm={() => void removeFromPool()}
        onCancel={() => setConfirmRemove(false)}
      />
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Shared contact">
        {content}
      </SidePanel>
    );
  }

  return content;
}

/**
 * PURE: the body of the "Remove from this shared circle?" confirmation.
 *
 * Removing SOMEONE ELSE'S contribution needs to answer the two questions that
 * copy for withdrawing your own does not: what happens to the person who shared
 * them (nothing — their own contact is untouched, which is literally true; an
 * eviction never writes their row), and whether it can be undone (they can share
 * the contact again). Naming the contributor is deliberate: this action is
 * visible to them.
 */
export function removeFromPoolMessage(who: string, sharedBy: string): string {
  return `${who} will leave this shared circle for everyone in it. ${sharedBy}'s own copy of this contact isn't affected, and they can share them again.`;
}

/** A single labelled shared-field row. */
function DetailRow({
  styles,
  label,
  value,
}: {
  styles: ReturnType<typeof makeStyles>;
  label: string;
  value: string;
}) {
  return (
    <View style={styles.detailRow}>
      <Eyebrow style={styles.detailLabel}>{label}</Eyebrow>
      <Body style={styles.detailValue}>{value}</Body>
    </View>
  );
}

/** First letter of the first two name tokens, uppercased (mirrors the app convention). */
function contactInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => t[0]?.toUpperCase() ?? '')
    .join('');
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: { flex: 1 },
    content: { gap: 0, paddingTop: Spacing.sm },
    headline: { marginTop: 4 },
    subhead: { marginTop: 10, marginBottom: Spacing.md },
    hint: { fontSize: 12, color: c.faint },
    footnote: { fontSize: 12, color: c.faint, marginTop: Spacing.md },
    centerCard: { marginTop: Spacing.xxl, alignItems: 'center', padding: Spacing.xl },
    identity: { alignItems: 'center', gap: 8, marginTop: Spacing.md, marginBottom: Spacing.lg },
    name: { fontSize: 20, textAlign: 'center', marginTop: 4 },
    attribution: { fontSize: 12.5, color: c.faint },
    detailsCard: {
      padding: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      gap: Spacing.sm,
    },
    detailRow: { gap: 2 },
    detailLabel: { fontSize: 11 },
    detailValue: { fontSize: 15 },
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
    dangerBtn: { borderColor: c.danger, marginTop: Spacing.md },
    dangerBtnText: { fontSize: 14, fontWeight: '700', color: c.danger },
    btnDisabled: { opacity: 0.5 },
  });
