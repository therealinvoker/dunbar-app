import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  InteractionManager,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  View,
} from 'react-native';

import { Grabber } from '@/components/Grabber';
import { PeoplePicker } from '@/components/PeoplePicker';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { getSetting, setSetting } from '@/data/repository';
import { listSharedCircleMembers } from '@/data/shared-circles';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import {
  buildConsentedContribution,
  FULL_CONSENT,
  saveSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import {
  buildCircleInviteMessage,
  circleInviteSubject,
  createOwnedSharedCircle,
  ensureOwnedCircleRegistered,
  mintCircleInvite,
  sharedCircleMapKey,
  sharedCircleShareAtKey,
  stopSharingCircle,
} from '@/lib/shared-circles/invite-link';
import { openText } from '@/lib/text-client';

type Phase = 'compose' | 'sharing' | 'shared' | 'error';

/** Grammar helper for the "N contact(s)" summaries. */
const contactWord = (n: number): string => (n === 1 ? 'contact' : 'contacts');

/**
 * SHARE CIRCLE — turn a LOCAL circle into a SHARED, POOLED circle (or add to one
 * you already share). Sharing is WHOLE-CIRCLE and shares ALL info: every contact
 * in the circle is contributed with all of its fields (name, phone, email AND
 * note), end-to-end encrypted. Anyone you invite sees the UNION of everyone's
 * contributions and can add their own, and each member can only withdraw the
 * contacts THEY added (never the other member's). New contacts added to the
 * circle later auto-join the pool (see `auto-share.ts`).
 *
 * Two entry shapes:
 *  - `{ circle, label }` — share a local circle: contribute the WHOLE circle
 *    (every member, all fields) and create the shared circle on first share.
 *  - `{ sharedId, label }` — add contacts to an EXISTING shared circle from any
 *    of your people (used by the pooled view's "Add contacts", so a joiner can
 *    contribute too). There is no single "circle" to share wholesale here, so
 *    this path keeps a simple people picker — but it also contributes ALL fields
 *    (no per-field choice).
 *
 * "Share with" reuses the Phase-1 invite/join link: pick a contact and we mint
 * the single-use join link and deliver it to them over text / email (falling
 * back to the share sheet), so "share with X" = create the pooled circle + send
 * X the join link. Gated by `isSharedCircleRelayConfigured()`; degrades
 * gracefully while dormant (everything persists locally, the round-trip no-ops).
 */
/**
 * Inputs for {@link ShareCircleView}. Passing these as props (rather than only
 * reading route params) lets the Circles board open the flow as an in-view
 * `SidePanel` slide-out with no navigation — `onClose` just tears the overlay
 * down. The `/share-circle` route (see the default export below) supplies the
 * same inputs from its params for native / deep-link launches.
 */
export type ShareCircleProps = {
  /** local circle key to share wholesale (mutually exclusive with `sharedId`). */
  circle?: string;
  /** display label for the circle / pool. */
  label?: string;
  /** add-to-existing: contribute to a shared circle already on this device. */
  sharedId?: string;
  /** dismiss the flow (pop the route, or close the in-view slide-out). */
  onClose: () => void;
  /**
   * Render the bare flow content WITHOUT the web `SidePanel` slide-out chrome, so
   * it can be embedded as a step inside another surface that already owns the card
   * chrome (e.g. the new-circle `Dialog`'s step 2). Native is unaffected — it never
   * had the SidePanel wrapper — this only skips it on web.
   */
  embedded?: boolean;
};

export function ShareCircleView({
  circle: circleParam,
  label: labelParam,
  sharedId: sharedIdRaw,
  onClose,
  embedded = false,
}: ShareCircleProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  const people = usePeople();
  const { name: userName } = useUserDisplayName();
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  const circleKey = typeof circleParam === 'string' && circleParam ? circleParam : undefined;
  // Add-to-existing mode: contribute to a shared circle already on this device
  // (from the pooled view), picking from ALL people rather than one local circle.
  const sharedIdParam = typeof sharedIdRaw === 'string' && sharedIdRaw ? sharedIdRaw : undefined;
  const label = typeof labelParam === 'string' && labelParam ? labelParam : 'circle';

  // The pool of people the user can contribute: a single local circle's members
  // when sharing a circle, or ALL of their people when adding to an existing
  // shared circle (the joiner-add path, which has no single local circle).
  const members = useMemo(() => {
    if (sharedIdParam) return people;
    return circleKey ? people.filter((p) => p.circle === circleKey) : [];
  }, [people, circleKey, sharedIdParam]);

  // Add-to-existing (`sharedIdParam`) mode only: which of ALL people the user has
  // picked to add to the pool. In circle mode there is no picker — the WHOLE
  // circle is always contributed — so this stays empty and unused.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [phase, setPhase] = useState<Phase>('compose');
  const [existingId, setExistingId] = useState<string | null>(sharedIdParam ?? null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // The contact to share the circle WITH (the invitee). When set, sharing mints
  // the join link and delivers it to them (text/email); when null, sharing just
  // surfaces the link for the share sheet / copy.
  const [invitee, setInvitee] = useState<Person | null>(null);
  const [inviteePickerOpen, setInviteePickerOpen] = useState(false);
  const [deliveredTo, setDeliveredTo] = useState<string | null>(null);

  // "Stop sharing" is a two-step, in-panel confirm (it affects everyone in the
  // pool), then an in-flight guard while the un-share writer runs.
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [stopping, setStopping] = useState(false);

  // The OTHER members already in the shared circle — "who this circle has been
  // shared with" (the local user is filtered out). Loaded for an already-shared
  // circle so the panel can show the current roster next to the invite picker.
  const [sharedWithNames, setSharedWithNames] = useState<string[]>([]);

  // Detect an already-shared local circle so we surface "manage" vs "create".
  // Deferred off the OPEN transition via `InteractionManager` so the settings
  // read never competes with the card's slide-in animation.
  useEffect(() => {
    let cancelled = false;
    const task = InteractionManager.runAfterInteractions(() => {
      void (async () => {
        if (sharedIdParam) {
          if (!cancelled) setExistingId(sharedIdParam);
          return;
        }
        if (!circleKey) return;
        const mapped = await getSetting(sharedCircleMapKey(circleKey));
        if (!cancelled) setExistingId(mapped ?? null);
      })();
    });
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [circleKey, sharedIdParam]);

  // Load the OTHER members of the shared circle (everyone except the local user)
  // for the "Already shared with" roster. Re-run whenever the target shared
  // circle changes or after a successful share.
  const reloadSharedWith = useCallback(async () => {
    if (!existingId) {
      setSharedWithNames([]);
      return;
    }
    const [roster, identity] = await Promise.all([
      listSharedCircleMembers(existingId),
      getOrCreateParticipantIdentity(),
    ]);
    const myId = identity?.participantId ?? '';
    const names = roster
      .filter((m) => m.participantId !== myId)
      .map((m) => (m.displayName ?? '').trim())
      .filter((n) => n.length > 0);
    setSharedWithNames(names);
  }, [existingId]);

  // Load the roster on mount AFTER the open transition: `reloadSharedWith` mints
  // the device identity (an ed25519 keypair on first use) and reads the member
  // list, so deferring it via `InteractionManager` keeps that crypto/DB work off
  // the frame the card is animating in. Post-share refreshes call
  // `reloadSharedWith` directly (not through here) and stay immediate.
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => {
      void reloadSharedWith();
    });
    return () => task.cancel();
  }, [reloadSharedWith]);

  // Toggle a person in/out of the add-to-existing selection (circle mode never
  // calls this — it contributes the whole circle).
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // The contacts that will actually be contributed on share: the WHOLE circle in
  // circle mode, or just the picked people in add-to-existing mode.
  const contributeMembers = useMemo(
    () => (sharedIdParam ? members.filter((m) => selectedIds.has(m.id)) : members),
    [members, sharedIdParam, selectedIds],
  );
  const includedCount = contributeMembers.length;

  // Whether the primary "Create & share" / "Update shared circle" action can run.
  // CIRCLE mode can ALWAYS share — even a brand-new, EMPTY circle becomes an
  // INVITE-ONLY pool others can join and contribute to (the registry-create +
  // invite-mint path needs no contributions; the contribution loop simply no-ops
  // on zero members, and contributions pool in later). ADD-TO-EXISTING mode still
  // requires the user to pick at least one contact, since its whole purpose is to
  // add contacts to a pool that already exists.
  const canShare = sharedIdParam ? includedCount > 0 : true;

  // Deliver the invite link to the chosen contact via the same messaging/email
  // reach-out the rest of the app uses: TEXT first (if they have a phone),
  // EMAIL only as a fallback. Returns the invitee's name on a successful
  // hand-off, else null (the caller then falls back to the share sheet / copy
  // link). Never throws.
  const deliverInvite = async (person: Person, url: string): Promise<string | null> => {
    const message = buildCircleInviteMessage(label, url);
    if (person.phone) {
      // NATIVE with the SMS composer available → use it. `expo-sms` is
      // native-only, so `isAvailableAsync()` is false on web/desktop (Expo Web
      // in Electron) — DON'T let that skip the text path and wrongly email a
      // contact who has a phone. On web/desktop we hand off to Messages through
      // the app's existing `sms:` deep link (`openText('messages', …)`, the same
      // helper the reach-out flow uses), prefilled with the invite body. A
      // successful launch counts as a text hand-off.
      const smsComposerAvailable =
        Platform.OS !== 'web' && (await SMS.isAvailableAsync().catch(() => false));
      if (smsComposerAvailable) {
        const { result } = await SMS.sendSMSAsync([person.phone], message).catch(() => ({
          result: 'error' as const,
        }));
        if (result !== 'error') return person.name;
      } else {
        const texted = await openText('messages', person.phone, message).catch(() => false);
        if (texted) return person.name;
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
    if (!canShare || phase !== 'compose') return;
    setPhase('sharing');
    const now = Date.now();
    // When the relay is live we MUST confirm the invite was durably stored
    // server-side before handing the user a link — otherwise they copy a link
    // whose `GET /api/circle-invite/<token>` 404s. When the relay is dormant
    // (pre-launch) we intentionally still surface the local link with a hint.
    const relayConfigured = isSharedCircleRelayConfigured();

    // Reuse the already-shared circle when managing; otherwise create one.
    let targetId = existingId;
    let circleRelayPersisted: boolean;
    if (!targetId) {
      const created = await createOwnedSharedCircle(label, userName || 'You', now);
      targetId = created?.circleId ?? null;
      circleRelayPersisted = created?.relayPersisted ?? false;
      if (targetId && circleKey) {
        await setSetting(sharedCircleMapKey(circleKey), targetId);
        // Stamp the share time so the device-sync merge resolves shared↔personal by
        // last-write-wins (a later un-share tombstone / re-share is compared to this).
        await setSetting(sharedCircleShareAtKey(circleKey), String(now));
      }
    } else {
      // An existing local mapping is NOT proof the relay knows this circle: an
      // earlier share may have created it locally but died before the relay
      // `create` persisted (e.g. at TLS), leaving no owner-member row. So
      // (re)register it on the relay — idempotent, and a no-op round-trip once
      // confirmed — BEFORE any ops/invite, which would otherwise all 401.
      circleRelayPersisted = await ensureOwnedCircleRegistered(targetId, userName || 'You', now);
      // Re-stamp the share time on manage/re-share so the merge sees a fresh share
      // (also upgrades a legacy, pre-timestamp mapping to a dated one). Mapping value
      // is unchanged, so badge readers are unaffected.
      if (circleKey) await setSetting(sharedCircleShareAtKey(circleKey), String(now));
    }
    if (!targetId) {
      setPhase('compose');
      return;
    }

    // With the relay live, if the circle isn't registered we CANNOT contribute
    // ops or mint an invite — every call would 401. Abort BEFORE the contribution
    // loop so we neither hammer the relay with doomed /ops posts (the retry
    // storm) nor hand out a dead link. When the relay is dormant (pre-launch) we
    // skip this and still persist everything locally as before.
    if (relayConfigured && !circleRelayPersisted) {
      setInviteUrl(null);
      setPhase('error');
      return;
    }

    // Whole-circle / all-info: every contributed contact shares ALL of its
    // fields (name, phone, email AND note). No per-field opt-out.
    for (const person of contributeMembers) {
      const change = buildConsentedContribution(
        {
          localContribId: person.id,
          name: person.name,
          phone: person.phone ?? null,
          email: person.email ?? null,
          note: person.contactNote ?? null,
        },
        FULL_CONSENT,
        now,
      );
      // Picking people on the Share screen is a deliberate add — see
      // `SaveContributionOptions.deliberateAdd`.
      if (change) await saveSharedContribution(targetId, change, { deliberateAdd: true });
    }

    // Mint the invite EAGERLY (not deferred to send/deliver): the copy button,
    // the displayed URL and any deliver path all reference this same invite.
    // Name the invite after the chosen contact so it shows as "Invited: <name>"
    // in the circle's pending-invite list (owner-only relay metadata).
    const minted = await mintCircleInvite(targetId, { label: invitee?.name ?? null, now });

    // With the relay live, refuse to expose a link unless BOTH the circle and
    // the invite row actually persisted — a swallowed failure here is exactly
    // what left `circle_invites` empty and handed the user a dead link.
    if (relayConfigured && (!circleRelayPersisted || !minted || !minted.relayPersisted)) {
      setInviteUrl(null);
      setPhase('error');
      return;
    }

    setInviteUrl(minted?.url ?? null);
    // If a contact was chosen, deliver the join link to them directly.
    if (minted?.url && invitee) {
      const delivered = await deliverInvite(invitee, minted.url);
      setDeliveredTo(delivered);
    }
    await reloadSharedWith();
    setPhase('shared');
  };

  // Retry a failed share: reset back to the compose step so the user can tap
  // the primary action again (a fresh mint attempt), never leaving them on a
  // dead link.
  const retry = () => {
    if (phase !== 'error') return;
    setInviteUrl(null);
    setDeliveredTo(null);
    setPhase('compose');
  };

  // Turn the shared circle back into a plain personal one. The writer stamps the
  // un-share tombstone, drops the mapping, and tears down the local relay/registry
  // rows; it never throws, so the panel just dismisses afterwards. The people in
  // the circle are untouched — only its shared status is removed.
  const stopSharing = async () => {
    if (!circleKey || stopping) return;
    setStopping(true);
    await stopSharingCircle(circleKey);
    setStopping(false);
    onClose();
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

  const primaryLabel = existingId ? 'Update shared circle' : 'Create & share';
  const primaryA11y = existingId ? 'Update shared circle' : 'Create and share circle';

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Shared circle</Eyebrow>

        {phase === 'error' ? (
          <>
            <Display style={styles.headline}>
              Couldn&apos;t create the invite.
            </Display>
            <Muted style={styles.subhead}>
              We couldn&apos;t reach the sharing service, so no invite link was created — nothing
              was shared. Your contacts stayed on this device. Please check your connection and try
              again.
            </Muted>
            <Pressable
              onPress={retry}
              accessibilityRole="button"
              accessibilityLabel="Try again"
              style={styles.primaryBtn}>
              <Body style={styles.primaryBtnText}>Try again</Body>
            </Pressable>
            <Pressable onPress={onClose} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Cancel</Body>
            </Pressable>
          </>
        ) : phase === 'shared' ? (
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
          </>
        ) : (
          <>
            <Display style={styles.headline}>
              Share <DisplayEm>{label}</DisplayEm>.
            </Display>
            <Muted style={styles.subhead}>
              {sharedIdParam
                ? `Add contacts to the ${label} pool. Everyone in the pool sees the combined contacts and can add their own — you can only withdraw the ones you added. All their info (name, phone, email and notes) leaves this device end-to-end encrypted.`
                : `Share the whole ${label} circle as a pool. Everyone you invite sees the combined contacts and can add their own — you can only withdraw the ones you added. Every contact and all their info (name, phone, email and notes) leaves this device end-to-end encrypted.`}
            </Muted>

            {sharedIdParam ? (
              // ADD-TO-EXISTING: there is no single local circle to share
              // wholesale (the pool is ALL people), so keep a simple people
              // picker — but every picked contact contributes ALL fields (no
              // per-field choice).
              <>
                <Eyebrow style={[styles.label, styles.sectionLabel]}>Contacts to add</Eyebrow>
                {members.length === 0 ? (
                  <Muted style={styles.hint}>You have no contacts to add yet.</Muted>
                ) : (
                  members.map((person) => {
                    const included = selectedIds.has(person.id);
                    return (
                      <View key={person.id} style={styles.personCard}>
                        <Pressable
                          onPress={() => toggleSelected(person.id)}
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
                      </View>
                    );
                  })
                )}
                <View style={styles.summaryCard}>
                  <Muted style={styles.summaryText}>
                    {includedCount === 0
                      ? 'Choose contacts to add to the shared pool. Each one shares all their info (name, phone, email, notes).'
                      : `Adding ${includedCount} ${contactWord(includedCount)} — all their info (name, phone, email, notes).`}
                  </Muted>
                </View>
              </>
            ) : (
              // CIRCLE MODE: the WHOLE circle is shared — no per-contact list,
              // no per-field chips. A single card states exactly what leaves.
              <View style={styles.summaryCard}>
                {members.length === 0 ? (
                  <Muted style={styles.summaryText}>
                    {label} is empty for now — share it as an invite-only pool. Anyone you invite can
                    join and add their own contacts, and you can add yours anytime. Everything stays
                    end-to-end encrypted.
                  </Muted>
                ) : (
                  <Muted style={styles.summaryText}>
                    Sharing the entire {label} circle — all {members.length}{' '}
                    {contactWord(members.length)} and all their info (name, phone, email, notes).
                    Everything leaves this device end-to-end encrypted.
                  </Muted>
                )}
              </View>
            )}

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

            {/* ALREADY SHARED WITH — the current roster of this pooled circle
                (everyone except you). Read-only: shows who the circle has been
                shared with so far. */}
            {existingId ? (
              <>
                <Eyebrow style={[styles.label, styles.sectionLabel]}>Already shared with</Eyebrow>
                {sharedWithNames.length === 0 ? (
                  <Muted style={styles.hint}>No one has joined this shared circle yet.</Muted>
                ) : (
                  sharedWithNames.map((name, i) => (
                    <View key={`${name}:${i}`} style={styles.memberRow}>
                      <Title style={styles.memberName} numberOfLines={1}>
                        {displayName(name)}
                      </Title>
                    </View>
                  ))
                )}
              </>
            ) : null}

            <Pressable
              onPress={share}
              disabled={!canShare || phase === 'sharing'}
              accessibilityRole="button"
              accessibilityLabel={primaryA11y}
              style={[styles.primaryBtn, (!canShare || phase === 'sharing') && styles.btnDisabled]}>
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

            {/* STOP SHARING — only when MANAGING an already-shared local circle
                (there is a mapping AND a local circle key). Destructive + affects
                everyone in the pool, so it takes a two-step in-panel confirm. */}
            {existingId && circleKey ? (
              confirmingStop ? (
                <View style={styles.stopConfirmCard}>
                  <Muted style={styles.stopConfirmText}>
                    Stop sharing {label}? It becomes a personal circle on your devices again, and the
                    people you shared it with stop getting your updates. Everyone in {label} stays on
                    this device.
                  </Muted>
                  <Pressable
                    onPress={stopSharing}
                    disabled={stopping}
                    accessibilityRole="button"
                    accessibilityLabel="Confirm stop sharing"
                    style={[styles.stopConfirmBtn, stopping && styles.btnDisabled]}>
                    {stopping ? (
                      <ActivityIndicator color={c.white} />
                    ) : (
                      <Body style={styles.stopConfirmBtnText}>Yes, stop sharing</Body>
                    )}
                  </Pressable>
                  <Pressable
                    onPress={() => setConfirmingStop(false)}
                    disabled={stopping}
                    accessibilityRole="button"
                    accessibilityLabel="Keep sharing"
                    style={styles.secondaryBtn}>
                    <Body style={styles.secondaryBtnText}>Keep sharing</Body>
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  onPress={() => setConfirmingStop(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Stop sharing this circle"
                  style={styles.stopBtn}>
                  <Body style={styles.stopBtnText}>Stop sharing</Body>
                </Pressable>
              )
            ) : null}
          </>
        )}
      </Screen>

      {/* On native, mount the invitee picker only while it's open so its people
          list / FlatList never builds on the share card's OPEN frame (it's a
          heavy sheet over ALL people). On web it stays mounted inside its
          SidePanel exactly as before — the web overlay path is unchanged. */}
      {Platform.OS === 'web' || inviteePickerOpen ? (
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
      ) : null}
      {emailClientPicker}
    </View>
  );

  // Embedded (step inside another card) or native: render the bare content. Only
  // the standalone web launch wraps it in the slide-out SidePanel.
  if (Platform.OS === 'web' && !embedded) {
    return (
      <SidePanel visible onClose={onClose} label="Share circle">
        {content}
      </SidePanel>
    );
  }

  return content;
}

/**
 * Route entry for `/share-circle` — reads the launch inputs from params and
 * renders the same {@link ShareCircleView}, dismissing by popping the route.
 * Keeps native and deep-links working; the desktop Circles board opens
 * `ShareCircleView` directly as an in-view slide-out instead of pushing here.
 */
export default function ShareCircle() {
  const router = useRouter();
  const params = useLocalSearchParams<{ circle?: string; label?: string; sharedId?: string }>();
  return (
    <ShareCircleView
      circle={typeof params.circle === 'string' ? params.circle : undefined}
      label={typeof params.label === 'string' ? params.label : undefined}
      sharedId={typeof params.sharedId === 'string' ? params.sharedId : undefined}
      onClose={() => router.back()}
    />
  );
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
    memberRow: {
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
    memberName: { flex: 1, fontSize: 15 },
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
    stopBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 46,
      marginTop: Spacing.sm,
      paddingVertical: 13,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    stopBtnText: { fontSize: 14, fontWeight: '700', color: c.danger },
    stopConfirmCard: {
      marginTop: Spacing.sm,
      padding: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
    },
    stopConfirmText: { fontSize: 13.5, lineHeight: 20, marginBottom: Spacing.sm },
    stopConfirmBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 48,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.danger,
    },
    stopConfirmBtnText: { fontSize: 14, fontWeight: '700', color: c.white },
  });
