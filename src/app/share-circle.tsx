import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { getSetting, setSetting } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import {
  buildConsentedContribution,
  type ContributionConsent,
  saveSharedContribution,
} from '@/lib/shared-circles/contributions';
import {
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
 * SHARE CIRCLE — create (or add to) a shared, pooled circle from a LOCAL circle.
 * The user picks which of their contacts to contribute and, per contact, exactly
 * which fields (name / phone / email / note) leave the device. Nothing is shared
 * unless explicitly selected; the data is end-to-end encrypted to the circle's
 * members through the relay. On confirm it creates the shared circle (owner),
 * writes the consented contributions locally (the sync loop pushes them), and
 * mints an invite link to deliver via the share sheet / copy.
 *
 * Entry points are gated by `isSharedCircleRelayConfigured()`, so this screen is
 * only reachable when the relay is live; it still degrades gracefully if opened
 * while dormant (everything persists locally, the network round-trip no-ops).
 */
export default function ShareCircle() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();
  const { name: userName } = useUserDisplayName();
  const params = useLocalSearchParams<{ circle?: string; label?: string }>();
  const circleKey = typeof params.circle === 'string' ? params.circle : undefined;
  const label = typeof params.label === 'string' && params.label ? params.label : 'circle';

  const members = useMemo(
    () => (circleKey ? people.filter((p) => p.circle === circleKey) : []),
    [people, circleKey],
  );

  // Per-person consent. Absent = not included (won't be contributed).
  const [consent, setConsent] = useState<Record<string, ContributionConsent>>({});
  const [phase, setPhase] = useState<Phase>('compose');
  const [existingId, setExistingId] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [sharedCircleId, setSharedCircleId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Detect an already-shared local circle so we surface "manage" vs "create".
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!circleKey) return;
      const mapped = await getSetting(sharedCircleMapKey(circleKey));
      if (!cancelled) setExistingId(mapped ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [circleKey]);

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
      await Share.share({
        message: `Join my "${label}" circle on Dunbar:\n${inviteUrl}`,
      });
    } catch {
      // user dismissed the share sheet
    }
  };

  const openPooled = () => {
    if (sharedCircleId) router.replace({ pathname: '/shared-circle/[id]', params: { id: sharedCircleId } });
  };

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
              Send this invite to the people you want in the pool. They can join, see what you
              shared, and add their own contacts — all end-to-end encrypted.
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
              Pick who to contribute and exactly what to share about each of them. Everything you
              select leaves this device end-to-end encrypted to the circle&apos;s members — nothing
              else is shared.
            </Muted>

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
                  ? 'No one selected yet.'
                  : `Contributing ${includedCount} ${includedCount === 1 ? 'contact' : 'contacts'}.`}
              </Muted>
            </View>

            <Pressable
              onPress={share}
              disabled={includedCount === 0 || phase === 'sharing'}
              accessibilityRole="button"
              accessibilityLabel={existingId ? 'Update shared circle' : 'Create and share circle'}
              style={[styles.primaryBtn, (includedCount === 0 || phase === 'sharing') && styles.btnDisabled]}>
              {phase === 'sharing' ? (
                <ActivityIndicator color={c.white} />
              ) : (
                <Body style={styles.primaryBtnText}>
                  {existingId ? 'Update shared circle' : 'Create & share'}
                </Body>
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
    personCard: {
      marginTop: Spacing.md,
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
      marginTop: Spacing.xl,
      padding: 14,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
    },
    summaryText: { fontSize: 13.5, lineHeight: 20 },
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
