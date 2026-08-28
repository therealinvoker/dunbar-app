import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  getSharedCircle,
  isSharedCircleMappedLocally,
  listSharedCircleMembers,
} from '@/data/shared-circles';
import type { SharedCircleMemberRow, SharedCircleRow } from '@/data/schema';
import type { Person } from '@/data/types';
import { useContactPicker } from '@/hooks/use-contact-picker';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { trackContactPickerOpened } from '@/lib/analytics';
import { buildSmsUrl } from '@/lib/invite';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import {
  buildCircleInviteMessage,
  circleInviteSubject,
  detectInviteRecipient,
  listPendingInvites,
  mintCircleInvite,
  type PendingInvite,
  revokeCircleInvite,
  revokeCircleMember,
} from '@/lib/shared-circles/invite-link';
import { pullSharedCircles } from '@/lib/shared-circles/scheduler';
import { personMatchesQuery } from '@/utils/person-search';

/** Contact autofill is native-only (the OS picker); web falls back to typing. */
const canPickContacts = Platform.OS === 'ios' || Platform.OS === 'android';

/** Cap the inline friend type-ahead so a long people list stays a short menu. */
const MAX_INVITE_SUGGESTIONS = 6;

/**
 * The handle Dunbar would invite a friend on: their primary phone (preferred, so
 * the SMS default applies) else their email. `''` when the friend carries
 * neither — such a person can't be invited and is excluded from the type-ahead.
 */
function friendInviteHandle(person: Person): string {
  return person.phone?.trim() || person.email?.trim() || '';
}

/** The screen's loaded view of a shared circle. */
type Loaded = {
  circle: SharedCircleRow | null;
  members: SharedCircleMemberRow[];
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
  /**
   * Pending invites (issued, not-yet-joined) fetched live from the relay —
   * OWNER-only, `[]` for members / dormant relay. Powers the "Invited" section.
   */
  pendingInvites: PendingInvite[];
};

/** Empty loaded state — reused by the initial state + the no-id early return. */
const EMPTY_LOADED: Loaded = {
  circle: null,
  members: [],
  myParticipantId: null,
  mappedLocally: false,
  pendingInvites: [],
};

/** Format an ISO-8601 expiry as a short human date; falls back to the raw value. */
function formatExpiry(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Management view for a SHARED (pooled) circle — a dedicated view (deliberately
 * SEPARATE from the normal people/circle assignment). Shows the circle's members
 * (participants who've joined) and, for the owner, the invite tooling: pending
 * invites, a minted shareable link, and a "+ Invite" flow that autofills a
 * recipient from Contacts (or a typed phone/email) and hands the invite off to
 * the OS SMS / email composer. The pooled-contacts list is intentionally not
 * rendered here (its data + sync layer stay intact for other surfaces).
 */
export default function SharedCircleView() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' ? params.id : undefined;
  // Native contact picker (autofills a recipient) + the shared email composer
  // (reused from the reach-out / assistant flows), both owner-only affordances.
  const { pickContact, picking } = useContactPicker();
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  // The user's own people (Dunbar friends), reactive — the source for the inline
  // recipient type-ahead below (NOT the OS address book, which the picker covers).
  const people = usePeople();

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Loaded>(EMPTY_LOADED);
  // Invite UI state (owner-only). `inviteRecipient` is the typed/autofilled
  // phone-or-email to send the invite to (blank = mint a link only);
  // `pickedLabel` is the chosen contact's name, used as the invite label + reset
  // on manual edits; `mintedUrl` is the freshly-minted shareable link to
  // copy/share; `inviteError` is a user-facing message (invalid recipient or a
  // failed mint) or null.
  const [inviteRecipient, setInviteRecipient] = useState('');
  const [pickedLabel, setPickedLabel] = useState<string | null>(null);
  const [mintedUrl, setMintedUrl] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  // Tokens / participant ids currently being revoked, so their row shows a
  // pending state and can't be double-tapped.
  const [busyToken, setBusyToken] = useState<string | null>(null);
  const [busyMember, setBusyMember] = useState<string | null>(null);

  // Pure IO: read the circle + members + identity + whether this
  // device has a shared mapping for the id + (owner-only) pending invites.
  // Returns the full view WITHOUT touching state, so callers own when to
  // `setData` (after an await, never synchronously inside an effect).
  const fetchState = useCallback(async (): Promise<Loaded> => {
    if (!id) return EMPTY_LOADED;
    const [circle, members, identity, mappedLocally] = await Promise.all([
      getSharedCircle(id),
      listSharedCircleMembers(id),
      getOrCreateParticipantIdentity(),
      isSharedCircleMappedLocally(id),
    ]);
    // Pending invites are owner-only + a relay round-trip; only fetch them when
    // this device owns the circle (listPendingInvites also guards, returning []).
    const pendingInvites = circle?.myRole === 'owner' ? await listPendingInvites(id) : [];
    return {
      circle,
      members,
      myParticipantId: identity?.participantId ?? null,
      mappedLocally,
      pendingInvites,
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
      // Best-effort foreground pull so the roster/invites are fresh when opened;
      // refresh the view after it applies anything. No-op when relay is dormant.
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

  const isMine = (participantId: string) => participantId === data.myParticipantId;
  const isOwner = data.circle?.myRole === 'owner';

  // OWNER: autofill the recipient field from the native contact picker. Prefers
  // the contact's phone (so the SMS default applies when they have both) and
  // remembers their name as the invite label. Cancel / empty contact → no-op.
  const chooseInviteContact = async () => {
    if (inviteBusy) return;
    // Intent on the tap, before the picker presents — a cancelled open is still
    // counted, matching the new-contact picker's instrumentation.
    trackContactPickerOpened('shared_circle');
    const entry = await pickContact();
    if (!entry) return;
    const value = entry.phone?.trim() || entry.email?.trim() || '';
    if (!value) return;
    setInviteRecipient(value);
    setPickedLabel(entry.name?.trim() || null);
    setInviteError(null);
  };

  // Keep manual edits authoritative: typing over an autofilled value drops the
  // remembered contact name so a stale label can't ride along with a new number.
  const onRecipientChange = (text: string) => {
    setInviteRecipient(text);
    setPickedLabel(null);
    if (inviteError) setInviteError(null);
  };

  // Inline friend type-ahead. Defers the filter (the repo's search-responsiveness
  // pattern, see the global Search overlay) and reuses the shared
  // `personMatchesQuery` so the searched fields (name / phone / email / …) match
  // everywhere. Only friends with a usable phone or email are offered — one with
  // neither can't be invited — and the list is capped to a short menu. Suppressed
  // once a friend/contact is picked (`pickedLabel` set): the field then holds a
  // resolved handle, not a fresh query, so we don't re-suggest over the choice.
  const deferredRecipient = useDeferredValue(inviteRecipient);
  const friendSuggestions = useMemo<Person[]>(() => {
    const q = deferredRecipient.trim();
    if (!q || pickedLabel) return [];
    const matches: Person[] = [];
    for (const person of people) {
      if (!friendInviteHandle(person)) continue;
      if (!personMatchesQuery(person, q)) continue;
      matches.push(person);
      if (matches.length >= MAX_INVITE_SUGGESTIONS) break;
    }
    return matches;
  }, [people, deferredRecipient, pickedLabel]);

  // OWNER: pick a Dunbar friend from the type-ahead. Fills the recipient with the
  // friend's resolved handle (phone preferred, else email — so it flows through
  // the same `detectInviteRecipient` → SMS/email path) and remembers their name
  // as the invite label. Setting `pickedLabel` also collapses the suggestion list.
  const chooseFriend = (person: Person) => {
    const handle = friendInviteHandle(person);
    if (!handle) return;
    setInviteRecipient(handle);
    setPickedLabel(person.name?.trim() || null);
    setInviteError(null);
  };

  // Hand a freshly-minted invite off to the OS SMS composer, falling back to a
  // `sms:` deep link when `expo-sms` isn't available (Simulator / web / desktop).
  const openSmsComposer = async (phone: string, message: string) => {
    const available = await SMS.isAvailableAsync().catch(() => false);
    if (available) {
      await SMS.sendSMSAsync([phone], message).catch(() => undefined);
      return;
    }
    await Linking.openURL(buildSmsUrl(phone, message)).catch(() => undefined);
  };

  // OWNER: the "+ Invite" action. Detects whether the recipient is a phone or an
  // email (blank = just mint a shareable link), ENSURES the invite link exists by
  // minting through the same relay path as the copy/share block, and FAILS LOUD —
  // never opening a composer on a link the relay didn't persist (the "dead link"
  // class of bug). Then opens the SMS or email composer prefilled with the invite
  // message + URL. On success it surfaces the link for manual copy/share too and
  // refreshes the pending list.
  const sendInvite = async () => {
    if (!id || inviteBusy) return;
    const raw = inviteRecipient.trim();
    const recipient = raw ? detectInviteRecipient(raw) : null;
    // A non-empty value that isn't a valid phone/email is a user error — refuse
    // rather than silently minting a link that goes nowhere.
    if (raw && !recipient) {
      setInviteError(
        'Enter a phone number or email address, or leave it blank to just create a link.',
      );
      return;
    }
    setInviteBusy(true);
    setInviteError(null);
    setMintedUrl(null);

    const label = pickedLabel?.trim() || (recipient ? recipient.value : null);
    const minted = await mintCircleInvite(id, { label });
    if (!minted || !minted.relayPersisted) {
      setInviteError("Couldn't create the invite — the sharing service was unreachable. Try again.");
      setInviteBusy(false);
      return;
    }
    setMintedUrl(minted.url);

    // Only open a composer when we have a recipient; a blank field just mints the
    // shareable link (the pre-existing "create a link to share yourself" flow).
    if (recipient) {
      const circleName = data.circle?.name ?? 'circle';
      const message = buildCircleInviteMessage(circleName, minted.url);
      if (recipient.kind === 'email') {
        await composeEmail({
          to: recipient.value,
          subject: circleInviteSubject(circleName),
          body: message,
        });
      } else {
        await openSmsComposer(recipient.value, message);
      }
    }

    setInviteRecipient('');
    setPickedLabel(null);
    await reload();
    setInviteBusy(false);
  };

  const copyInvite = async () => {
    if (!mintedUrl) return;
    await Clipboard.setStringAsync(mintedUrl);
  };

  const shareInvite = async () => {
    if (!mintedUrl) return;
    const message = buildCircleInviteMessage(data.circle?.name ?? 'circle', mintedUrl);
    try {
      await Share.share({ message });
    } catch {
      // The user dismissing the share sheet is not an error.
    }
  };

  // OWNER: revoke a pending invite so its link stops working; refresh the list.
  const revokeInvite = async (token: string) => {
    if (!id || busyToken) return;
    setBusyToken(token);
    await revokeCircleInvite(id, token);
    await reload();
    setBusyToken(null);
  };

  // OWNER: eject a joined member (drops their pooled contacts too); reload.
  const removeMember = async (participantId: string) => {
    if (!id || busyMember) return;
    setBusyMember(participantId);
    await revokeCircleMember(id, participantId);
    await reload();
    setBusyMember(null);
  };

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
              A pooled circle where everyone contributes their own contacts.
            </Muted>

            {/* MEMBERS = the people/devices who've JOINED this pool (participants),
                NOT the contacts you contribute. The OWNER can remove any
                non-owner member (drops their pooled contacts too); nobody can
                remove the owner or themselves. */}
            <View style={styles.membersCard}>
              <Eyebrow style={styles.label}>
                {data.members.length} {data.members.length === 1 ? 'member' : 'members'}
              </Eyebrow>
              {data.members.map((m) => {
                const mine = isMine(m.participantId);
                const canRemove = isOwner && m.role !== 'owner' && !mine;
                return (
                  <View key={m.participantId} style={styles.memberRow}>
                    <Body style={styles.memberName} numberOfLines={1}>
                      {m.displayName || 'Member'}
                      {mine ? ' (you)' : m.role === 'owner' ? ' · owner' : ''}
                    </Body>
                    {canRemove ? (
                      <Pressable
                        onPress={() => removeMember(m.participantId)}
                        disabled={busyMember === m.participantId}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${m.displayName || 'member'}`}
                        style={styles.rowActionBtn}>
                        <Body style={styles.rowActionText}>
                          {busyMember === m.participantId ? 'Removing…' : 'Remove'}
                        </Body>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
              <Muted style={styles.membersHint}>
                People who&apos;ve joined this shared circle. Everyone&apos;s contributed contacts
                appear as cards in the circle on your board.
              </Muted>
            </View>

            {/* INVITED (owner-only) = people you've invited who HAVEN'T joined yet
                — pending relay invites, each revocable so its link stops working.
                Plus an inline "invite someone" affordance: autofill/type a phone
                or email and "+ Invite" mints a link and hands it to the OS SMS /
                email composer (blank recipient just mints a shareable link). */}
            {isOwner ? (
              <>
                <Eyebrow style={[styles.label, styles.sectionLabel]}>
                  Invited ({data.pendingInvites.length})
                </Eyebrow>
                <Muted style={styles.hint}>
                  People you&apos;ve invited who haven&apos;t joined yet. Revoke to disable a link.
                </Muted>

                {data.pendingInvites.map((inv) => (
                  <View key={inv.token} style={styles.inviteRow}>
                    <View style={styles.inviteText}>
                      <Body style={styles.inviteName} numberOfLines={1}>
                        {inv.label || 'Invite link'}
                      </Body>
                      <Muted style={styles.inviteSub}>Expires {formatExpiry(inv.expiresAt)}</Muted>
                    </View>
                    <Pressable
                      onPress={() => revokeInvite(inv.token)}
                      disabled={busyToken === inv.token}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`Revoke invite ${inv.label || 'link'}`}
                      style={styles.rowActionBtn}>
                      <Body style={styles.rowActionText}>
                        {busyToken === inv.token ? 'Revoking…' : 'Revoke'}
                      </Body>
                    </Pressable>
                  </View>
                ))}

                {mintedUrl ? (
                  <View style={styles.mintedCard}>
                    <Body style={styles.mintedUrl} numberOfLines={2}>
                      {mintedUrl}
                    </Body>
                    <View style={styles.mintedActions}>
                      <Pressable
                        onPress={copyInvite}
                        accessibilityRole="button"
                        accessibilityLabel="Copy invite link"
                        style={styles.rowActionBtn}>
                        <Body style={styles.rowActionText}>Copy</Body>
                      </Pressable>
                      <Pressable
                        onPress={shareInvite}
                        accessibilityRole="button"
                        accessibilityLabel="Share invite link"
                        style={styles.rowActionBtn}>
                        <Body style={styles.rowActionText}>Share…</Body>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {/* Autofill a recipient from the address book (native only), or
                    type a phone / email below. Both feed the same "+ Invite"
                    send flow. */}
                {canPickContacts ? (
                  <Pressable
                    onPress={chooseInviteContact}
                    disabled={inviteBusy || picking}
                    accessibilityRole="button"
                    accessibilityLabel="Choose a contact to invite"
                    style={[
                      styles.pickContactBtn,
                      (inviteBusy || picking) && styles.pickContactBtnDisabled,
                    ]}>
                    <Body style={styles.pickContactText}>
                      {picking ? 'Opening Contacts…' : 'Choose from Contacts'}
                    </Body>
                  </Pressable>
                ) : null}

                <View style={styles.inviteForm}>
                  <TextInput
                    value={inviteRecipient}
                    onChangeText={onRecipientChange}
                    placeholder="Phone or email (optional)"
                    placeholderTextColor={c.faint}
                    editable={!inviteBusy}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel="Invite recipient phone or email"
                    style={styles.inviteInput}
                  />
                  <Pressable
                    onPress={sendInvite}
                    disabled={inviteBusy}
                    accessibilityRole="button"
                    accessibilityLabel="Send invite"
                    style={styles.inviteCreateBtn}>
                    <Body style={styles.inviteCreateText}>
                      {inviteBusy ? 'Sending…' : '+ Invite'}
                    </Body>
                  </Pressable>
                </View>

                {/* Inline friend type-ahead: matching Dunbar friends (with a
                    usable phone/email) as you type. Tapping one fills the field
                    with their handle + name, then the same "+ Invite" send flow
                    runs. Manual phone/email typing still works when nothing
                    matches. */}
                {friendSuggestions.length > 0 ? (
                  <View style={styles.suggestions}>
                    {friendSuggestions.map((person) => {
                      const handle = friendInviteHandle(person);
                      return (
                        <Pressable
                          key={person.id}
                          onPress={() => chooseFriend(person)}
                          accessibilityRole="button"
                          accessibilityLabel={`Invite ${person.name} (${handle})`}
                          style={styles.suggestionRow}>
                          <Body style={styles.suggestionName} numberOfLines={1}>
                            {person.name}
                          </Body>
                          <Muted style={styles.suggestionHandle} numberOfLines={1}>
                            {handle}
                          </Muted>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}

                <Muted style={styles.hint}>
                  Start typing to invite a friend, or enter any phone or email to text or email the
                  invite. Leave it blank to just create a link to share yourself.
                </Muted>
                {inviteError ? (
                  <Muted style={styles.inviteErrorText}>{inviteError}</Muted>
                ) : null}
              </>
            ) : null}

            <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.secondaryBtn}>
              <Body style={styles.secondaryBtnText}>Done</Body>
            </Pressable>
          </>
        )}
      </Screen>
      {/* One-time email-app chooser for the "+ Invite" email path (rendered once,
          mirrors the reach-out / assistant flows). Inert until an email invite
          is sent with no client chosen yet. */}
      {emailClientPicker}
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
    memberRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      minHeight: 32,
    },
    memberName: { flex: 1, fontSize: 13.5 },
    rowActionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    rowActionText: { fontSize: 12, fontWeight: '600', color: c.danger },
    inviteRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      marginTop: Spacing.sm,
      padding: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    inviteText: { flex: 1, gap: 2 },
    inviteName: { fontSize: 14 },
    inviteSub: { fontSize: 11.5, color: c.faint },
    mintedCard: {
      marginTop: Spacing.sm,
      padding: 12,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      gap: Spacing.sm,
    },
    mintedUrl: { fontSize: 12.5 },
    mintedActions: { flexDirection: 'row', gap: Spacing.sm },
    inviteForm: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
    inviteInput: {
      flex: 1,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      color: c.ink,
      fontSize: 14,
    },
    inviteCreateBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    inviteCreateText: { fontSize: 14, fontWeight: '700', color: c.ink },
    inviteErrorText: { fontSize: 12, color: c.danger, marginTop: 6 },
    suggestions: {
      marginTop: Spacing.sm,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      overflow: 'hidden',
    },
    suggestionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    suggestionName: { flex: 1, fontSize: 14 },
    suggestionHandle: { fontSize: 12, color: c.faint, flexShrink: 0 },
    pickContactBtn: {
      marginTop: Spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
      paddingVertical: 12,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.accentSoft,
      backgroundColor: c.accentWash,
    },
    pickContactBtnDisabled: { opacity: 0.55 },
    pickContactText: { fontSize: 14, fontWeight: '700', color: c.accent },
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
