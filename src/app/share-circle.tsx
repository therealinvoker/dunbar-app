import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { PeoplePicker } from '@/components/PeoplePicker';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { getSetting, setSetting } from '@/data/repository';
import { listSharedCircleContributions } from '@/data/shared-circles';
import type { SharedCircleContributionRow } from '@/data/schema';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import {
  buildConsentedContribution,
  type ContributionConsent,
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import {
  buildCircleInviteMessage,
  circleInviteSubject,
  createOwnedSharedCircle,
  mintCircleInvite,
  sharedCircleMapKey,
} from '@/lib/shared-circles/invite-link';

/** The per-field consent fields, in display order (name first — it's mandatory). */
const CONSENT_FIELDS: { key: keyof ContributionConsent; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'note', label: 'Note' },
];

/** A person is "included" (will be contributed) when their name consent is on. */
function defaultConsent(): ContributionConsent {
  return { name: true, phone: false, email: false, note: false };
}

type Phase = 'compose' | 'sharing' | 'shared';

/**
 * SHARE CIRCLE — turn a LOCAL circle into a SHARED, POOLED circle (or add to one
 * you already share). The whole circle is shared as a pool: you contribute your
 * own contacts (choosing exactly which fields leave the device, end-to-end
 * encrypted), anyone you invite sees the UNION of everyone's contributions and
 * can add their own, and each member can only withdraw the contacts THEY added
 * (never the other member's).
 *
 * Two entry shapes:
 *  - `{ circle, label }` — share a local circle (contribute that circle's
 *    members; create the shared circle on first share).
 *  - `{ sharedId, label }` — add contacts to an EXISTING shared circle from any
 *    of your people (used by the pooled view's "Add contacts", so a joiner can
 *    contribute too).
 *
 * "Share with" reuses the Phase-1 invite/join link: pick a contact and we mint
 * the single-use join link and deliver it to them over text / email (falling
 * back to the share sheet), so "share with X" = create the pooled circle + send
 * X the join link. Gated by `isSharedCircleRelayConfigured()`; degrades
 * gracefully while dormant (everything persists locally, the round-trip no-ops).
 */
export default function ShareCircle() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();
  const { name: userName } = useUserDisplayName();
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  const params = useLocalSearchParams<{ circle?: string; label?: string; sharedId?: string }>();
  const circleKey = typeof params.circle === 'string' ? params.circle : undefined;
  // Add-to-existing mode: contribute to a shared circle already on this device
  // (from the pooled view), picking from ALL people rather than one local circle.
  const sharedIdParam = typeof params.sharedId === 'string' && params.sharedId ? params.sharedId : undefined;
  const label = typeof params.label === 'string' && params.label ? params.label : 'circle';

  // The pool of people the user can contribute: a single local circle's members
  // when sharing a circle, or ALL of their people when adding to an existing
  // shared circle (the joiner-add path, which has no single local circle).
  const members = useMemo(() => {
    if (sharedIdParam) return people;
    return circleKey ? people.filter((p) => p.circle === circleKey) : [];
  }, [people, circleKey, sharedIdParam]);

  // Per-person consent. Absent = not included (won't be contributed).
  const [consent, setConsent] = useState<Record<string, ContributionConsent>>({});
  const [phase, setPhase] = useState<Phase>('compose');
  // Ids we've already default-seeded, so a deliberate de-selection (which deletes
  // the id from `consent`) is never re-seeded when the reactive people list
  // re-renders. Only used in the circle-share (opt-out) path below.
  const seededIdsRef = useRef<Set<string>>(new Set());
  const [existingId, setExistingId] = useState<string | null>(sharedIdParam ?? null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [sharedCircleId, setSharedCircleId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // The contact to share the circle WITH (the invitee). When set, sharing mints
  // the join link and delivers it to them (text/email); when null, sharing just
  // surfaces the link for the share sheet / copy.
  const [invitee, setInvitee] = useState<Person | null>(null);
  const [inviteePickerOpen, setInviteePickerOpen] = useState(false);
  const [deliveredTo, setDeliveredTo] = useState<string | null>(null);

  // The user's OWN live contributions to the already-shared circle, shown with a
  // per-owner Withdraw affordance (the removal model: you can only withdraw the
  // contacts YOU added). Loaded for an existing/managed shared circle.
  const [myContributions, setMyContributions] = useState<SharedCircleContributionRow[]>([]);

  // Detect an already-shared local circle so we surface "manage" vs "create".
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (sharedIdParam) {
        if (!cancelled) setExistingId(sharedIdParam);
        return;
      }
      if (!circleKey) return;
      const mapped = await getSetting(sharedCircleMapKey(circleKey));
      if (!cancelled) setExistingId(mapped ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [circleKey, sharedIdParam]);

  // Load the user's own contributions for the shared circle (for the withdraw
  // list). Re-run whenever the target shared circle changes or after a withdraw.
  const reloadMyContributions = useCallback(async () => {
    if (!existingId) {
      setMyContributions([]);
      return;
    }
    const [rows, identity] = await Promise.all([
      listSharedCircleContributions(existingId),
      getOrCreateParticipantIdentity(),
    ]);
    const mine = identity ? rows.filter((r) => r.contributorId === identity.participantId) : [];
    setMyContributions(mine);
  }, [existingId]);

  useEffect(() => {
    void (async () => {
      await reloadMyContributions();
    })();
  }, [reloadMyContributions]);

  // Sharing a LOCAL circle shares the WHOLE circle by default (opt-out): seed
  // every member's consent to included (name on, matching a manual include) so
  // the user contributes the whole circle unless they uncheck individuals. We
  // seed each id only once (tracked in `seededIdsRef`) so a deliberate
  // de-selection isn't clobbered on a reactive people update, and only seed ids
  // not already present so explicit per-field edits are preserved. The
  // add-to-existing (`sharedIdParam`) mode stays opt-in — its pool is ALL people,
  // so we never pre-select everyone there.
  useEffect(() => {
    if (sharedIdParam || !circleKey) return;
    const unseen = members.filter((m) => !seededIdsRef.current.has(m.id));
    if (unseen.length === 0) return;
    for (const m of unseen) seededIdsRef.current.add(m.id);
    setConsent((prev) => {
      const next = { ...prev };
      for (const m of unseen) if (!(m.id in next)) next[m.id] = defaultConsent();
      return next;
    });
  }, [members, circleKey, sharedIdParam]);

  const isIncluded = (id: string) => !!consent[id]?.name;

  const toggleInclude = (id: string) => {
    setConsent((prev) => {
      const next = { ...prev };
      if (next[id]?.name) delete next[id];
      else next[id] = defaultConsent();
      return next;
    });
  };

  const toggleField = (id: string, field: keyof ContributionConsent) => {
    setConsent((prev) => {
      const current = prev[id] ?? defaultConsent();
      // Toggling name off removes the person from the contribution set.
      if (field === 'name' && current.name) {
        const next = { ...prev };
        delete next[id];
        return next;
      }
      return { ...prev, [id]: { ...current, [field]: !current[field] } };
    });
  };

  const includedCount = useMemo(
    () => members.filter((m) => isIncluded(m.id)).length,
    [members, consent], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const withdraw = async (contribution: SharedCircleContributionRow) => {
    if (!existingId) return;
    // Stored id is `<participantId>:<localContribId>`; withdraw takes the local
    // half (the owner half is re-derived from the device identity).
    const localId = contribution.id.slice(contribution.id.indexOf(':') + 1);
    await withdrawSharedContribution(existingId, localId);
    await reloadMyContributions();
  };

  const fieldValue = (person: Person, field: keyof ContributionConsent): string | null => {
    switch (field) {
      case 'name':
        return person.name;
      case 'phone':
        return person.phone ?? null;
      case 'email':
        return person.email ?? null;
      case 'note':
        return person.contactNote ?? null;
    }
  };

  // Deliver the invite link to the chosen contact via the same messaging/email
  // reach-out the rest of the app uses: text first (if they have a phone),
  // otherwise email. Returns the invitee's name on a successful hand-off, else
  // null (the caller then falls back to the share sheet / copy link). Never
  // throws.
  const deliverInvite = async (person: Person, url: string): Promise<string | null> => {
    const message = buildCircleInviteMessage(label, url);
    if (person.phone) {
      const available = await SMS.isAvailableAsync().catch(() => false);
      if (available) {
        const { result } = await SMS.sendSMSAsync([person.phone], message).catch(() => ({
          result: 'error' as const,
        }));
        if (result !== 'error') return person.name;
      }
    }
    if (person.email) {
      const sent = await composeEmail({
        to: person.email,
        subject: circleInviteSubject(label),
        body: message,
      }).catch(() => null);
      if (sent && sent.outcome !== 'cancelled') return person.name;
    }
    return null;
  };

  const share = async () => {
    if (includedCount === 0 || phase !== 'compose') return;
    setPhase('sharing');
    const now = Date.now();

    // Reuse the already-shared circle when managing; otherwise create one.
    let targetId = existingId;
    if (!targetId) {
      const created = await createOwnedSharedCircle(label, userName || 'You', now);
      targetId = created?.circleId ?? null;
      if (targetId && circleKey) await setSetting(sharedCircleMapKey(circleKey), targetId);
    }
    if (!targetId) {
      setPhase('compose');
      return;
    }
    setSharedCircleId(targetId);

    for (const person of members) {
      if (!isIncluded(person.id)) continue;
      const selection = consent[person.id];
      const change = buildConsentedContribution(
        {
          localContribId: person.id,
          name: person.name,
          phone: person.phone ?? null,
          email: person.email ?? null,
          note: person.contactNote ?? null,
        },
        selection,
        now,
      );
      if (change) await saveSharedContribution(targetId, change);
    }

    const minted = await mintCircleInvite(targetId, now);
    setInviteUrl(minted?.url ?? null);
    // If a contact was chosen, deliver the join link to them directly.
    if (minted?.url && invitee) {
      const delivered = await deliverInvite(invitee, minted.url);
      setDeliveredTo(delivered);
    }
    await reloadMyContributions();
    setPhase('shared');
  };

  const copy = async () => {
    if (!inviteUrl) return;
    await Clipboard.setStringAsync(inviteUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const shareSheet = async () => {
    if (!inviteUrl) return;
    try {
      await Share.share({ message: buildCircleInviteMessage(label, inviteUrl) });
    } catch {
      // user dismissed the share sheet
    }
  };

  const openPooled = () => {
    if (sharedCircleId) router.replace({ pathname: '/shared-circle/[id]', params: { id: sharedCircleId } });
  };

  const primaryLabel = existingId ? 'Update shared circle' : 'Create & share';
  const primaryA11y = existingId ? 'Update shared circle' : 'Create and share circle';

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Shared circle</Eyebrow>

        {phase === 'shared' ? (
          <>
            <Display style={styles.headline}>
              <DisplayEm>{label}</DisplayEm> is shared.
            </Display>
            <Muted style={styles.subhead}>
              {deliveredTo
                ? `We sent ${deliveredTo} a link to join. They'll see everything you pooled and can add their own contacts — all end-to-end encrypted.`
                : 'Send this invite to the people you want in the pool. They can join, see what you shared, and add their own contacts — all end-to-end encrypted.'}
            </Muted>
            {inviteUrl ? (
              <View style={styles.linkBox}>
                <Muted style={styles.linkText} selectable numberOfLines={2}>
                  {inviteUrl}
                </Muted>
              </View>
            ) : (
              <Muted style={styles.hint}>
                The circle was saved on this device. The invite link will work once the relay is
                enabled.
              </Muted>
            )}
            {inviteUrl ? (
              <>
                <Pressable onPress={shareSheet} accessibilityRole="button" style={styles.primaryBtn}>
                  <Body style={styles.primaryBtnText}>Share invite…</Body>
                </Pressable>
                <Pressable onPress={copy} accessibilityRole="button" style={styles.secondaryBtn}>
                  <Body style={styles.secondaryBtnText}>{copied ? 'Copied ✓' : 'Copy link'}</Body>
                </Pressable>
              </>
            ) : null}
            <Pressable onPress={openPooled} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Open pooled circle</Body>
            </Pressable>
          </>
        ) : (
          <>
            <Display style={styles.headline}>
              Share <DisplayEm>{label}</DisplayEm>.
            </Display>
            <Muted style={styles.subhead}>
              Share the whole {label} circle as a pool. Everyone you invite sees the combined
              contacts and can add their own; you can only withdraw the ones you added. Pick who to
              contribute and exactly what to share about each — everything selected leaves this
              device end-to-end encrypted.
            </Muted>

            <Eyebrow style={[styles.label, styles.sectionLabel]}>Contacts you&apos;ll add</Eyebrow>
            {members.length === 0 ? (
              <Muted style={styles.hint}>This circle has no contacts to contribute yet.</Muted>
            ) : (
              members.map((person) => {
                const included = isIncluded(person.id);
                const selection = consent[person.id];
                return (
                  <View key={person.id} style={styles.personCard}>
                    <Pressable
                      onPress={() => toggleInclude(person.id)}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: included }}
                      accessibilityLabel={`Contribute ${displayName(person.name)}`}
                      style={styles.personHeader}>
                      <View style={[styles.checkbox, included && styles.checkboxOn]}>
                        {included ? <Body style={styles.checkMark}>✓</Body> : null}
                      </View>
                      <Title style={styles.personName} numberOfLines={1}>
                        {displayName(person.name)}
                      </Title>
                    </Pressable>
                    {included ? (
                      <View style={styles.fieldRow}>
                        {CONSENT_FIELDS.map((f) => {
                          const value = fieldValue(person, f.key);
                          const hasValue = f.key === 'name' || !!(value && value.trim());
                          const on = f.key === 'name' ? true : !!selection?.[f.key];
                          return (
                            <Pressable
                              key={f.key}
                              onPress={() => hasValue && toggleField(person.id, f.key)}
                              disabled={!hasValue}
                              accessibilityRole="switch"
                              accessibilityState={{ checked: on, disabled: !hasValue }}
                              accessibilityLabel={`Share ${f.label} for ${displayName(person.name)}`}
                              style={[
                                styles.fieldChip,
                                on && styles.fieldChipOn,
                                !hasValue && styles.fieldChipDisabled,
                              ]}>
                              <Body style={[styles.fieldChipText, on && styles.fieldChipTextOn]}>
                                {f.label}
                              </Body>
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            <View style={styles.summaryCard}>
              <Muted style={styles.summaryText}>
                {includedCount === 0
                  ? circleKey && !sharedIdParam
                    ? 'Everyone in this circle is included by default — uncheck anyone you\u2019d rather not share, or re-check to add them back.'
                    : 'Choose contacts above to add them to the shared pool.'
                  : `Contributing ${includedCount} ${includedCount === 1 ? 'contact' : 'contacts'}.`}
              </Muted>
            </View>

            {/* SHARE WITH — pick the contact to invite; the join link is delivered
                to them directly (text/email). Optional: leave unset to just get a
                link to share yourself. */}
            <Eyebrow style={[styles.label, styles.sectionLabel]}>Share with</Eyebrow>
            {invitee ? (
              <View style={styles.inviteeCard}>
                <View style={styles.inviteeText}>
                  <Title style={styles.inviteeName} numberOfLines={1}>
                    {displayName(invitee.name)}
                  </Title>
                  <Muted style={styles.inviteeSub} numberOfLines={1}>
                    {invitee.phone
                      ? `We'll text them the invite`
                      : invitee.email
                        ? `We'll email them the invite`
                        : 'No phone or email — you can still copy the link'}
                  </Muted>
                </View>
                <Pressable
                  onPress={() => setInvitee(null)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Clear selected contact"
                  style={styles.inviteeClear}>
                  <Body style={styles.inviteeClearText}>Clear</Body>
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => setInviteePickerOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Choose a contact to share with"
                style={styles.chooseBtn}>
                <Body style={styles.chooseBtnText}>Choose a contact…</Body>
              </Pressable>
            )}

            {/* CONTACTS YOU'VE ADDED — per-owner removal for an already-shared
                circle: withdraw only the contacts YOU contributed. */}
            {existingId ? (
              <>
                <Eyebrow style={[styles.label, styles.sectionLabel]}>Contacts you&apos;ve added</Eyebrow>
                {myContributions.length === 0 ? (
                  <Muted style={styles.hint}>
                    You haven&apos;t added anyone to this shared circle yet.
                  </Muted>
                ) : (
                  myContributions.map((contribution) => (
                    <View key={contribution.id} style={styles.withdrawRow}>
                      <Title style={styles.withdrawName} numberOfLines={1}>
                        {contribution.name}
                      </Title>
                      <Pressable
                        onPress={() => withdraw(contribution)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`Withdraw ${contribution.name}`}
                        style={styles.withdrawBtn}>
                        <Body style={styles.withdrawText}>Withdraw</Body>
                      </Pressable>
                    </View>
                  ))
                )}
              </>
            ) : null}

            <Pressable
              onPress={share}
              disabled={includedCount === 0 || phase === 'sharing'}
              accessibilityRole="button"
              accessibilityLabel={primaryA11y}
              style={[styles.primaryBtn, (includedCount === 0 || phase === 'sharing') && styles.btnDisabled]}>
              {phase === 'sharing' ? (
                <ActivityIndicator color={c.white} />
              ) : (
                <Body style={styles.primaryBtnText}>{primaryLabel}</Body>
              )}
            </Pressable>
            {!isSharedCircleRelayConfigured() ? (
              <Muted style={styles.hint}>
                Sharing is being set up — the circle saves locally and syncs once it&apos;s enabled.
              </Muted>
            ) : null}
          </>
        )}
      </Screen>

      <PeoplePicker
        visible={inviteePickerOpen}
        onClose={() => setInviteePickerOpen(false)}
        onSelect={(person) => {
          setInvitee(person);
          setInviteePickerOpen(false);
        }}
        title="Share with"
        heading="Who should join this circle?"
        subtitle="We'll send them a private link to join the pool."
        emptyText="No people to invite yet."
        label="Choose a contact to share with"
      />
      {emailClientPicker}
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Share circle">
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
    label: { fontSize: 11 },
    sectionLabel: { marginTop: Spacing.lg, marginBottom: 4 },
    personCard: {
      marginTop: Spacing.sm,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      gap: 10,
    },
    personHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    checkbox: {
      width: 22,
      height: 22,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.bg,
    },
    checkboxOn: { backgroundColor: c.accent, borderColor: c.accent },
    checkMark: { color: c.white, fontSize: 13, fontWeight: '700' },
    personName: { flex: 1, fontSize: 15 },
    fieldRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 32 },
    fieldChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    fieldChipOn: { backgroundColor: c.accent, borderColor: c.accent },
    fieldChipDisabled: { opacity: 0.35 },
    fieldChipText: { fontSize: 12.5, fontWeight: '600', color: c.muted },
    fieldChipTextOn: { color: c.white },
    summaryCard: {
      marginTop: Spacing.md,
      padding: 14,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
    },
    summaryText: { fontSize: 13.5, lineHeight: 20 },
    chooseBtn: {
      marginTop: Spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 46,
      paddingVertical: 13,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chooseBtnText: { fontSize: 14, fontWeight: '700', color: c.ink },
    inviteeCard: {
      marginTop: Spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    inviteeText: { flex: 1, gap: 2 },
    inviteeName: { fontSize: 15 },
    inviteeSub: { fontSize: 12.5 },
    inviteeClear: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    inviteeClearText: { fontSize: 12, fontWeight: '600', color: c.muted },
    withdrawRow: {
      marginTop: Spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    withdrawName: { flex: 1, fontSize: 15 },
    withdrawBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    withdrawText: { fontSize: 12, fontWeight: '600', color: c.danger },
    linkBox: {
      marginTop: Spacing.md,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.bg,
    },
    linkText: { fontSize: 13 },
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
