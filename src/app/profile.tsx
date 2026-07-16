import * as Linking from 'expo-linking';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  clearUserContactId,
  refreshLinkedContactName,
  useLinkedContact,
} from '@/hooks/use-linked-contact';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import {
  getUserProfile,
  linkMyContactCard,
  unlinkMyContactCard,
  useUserProfile,
} from '@/hooks/use-user-profile';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { getOrCreateAnonId } from '@/lib/analytics';
import { formatBirthdayInput, parseBirthdayInput } from '@/lib/birthday-input';
import { firstNameOf } from '@/lib/broadcast';
import { initialsFromName } from '@/lib/format';
import {
  buildFriendUpdateUrl,
  generateFriendUpdateToken,
  INFO_FIELD_ORDER,
  INFO_REQUEST_TTL_MS,
} from '@/lib/info-request';
import { mintInfoRequest } from '@/lib/info-request-sync';

/**
 * Settings ▸ Profile, presented as a slide-up bottom-sheet modal (mirrors
 * `request-info` and the connection screens). Shows the user's own details —
 * avatar, name, phone, email, mailing address, birthday — all editable and
 * persisted. Linking the user's contact card auto-fills every field (including
 * the photo) and keeps the display name in sync; the "Test Update Information
 * Assistant" action mints a real friend-update request for every requestable
 * field and opens the resulting link so the user can preview the form.
 */
export default function Profile() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const { name, setName } = useUserDisplayName();
  const { profile, setPhone, setEmail, setMailingAddress, setBirthday } = useUserProfile();
  const { contactId, notFound: linkedContactMissing } = useLinkedContact();
  const contactLinked = contactId !== '';

  const [nameDraft, setNameDraft] = useState(name);
  const [phoneDraft, setPhoneDraft] = useState(profile.phone);
  const [emailDraft, setEmailDraft] = useState(profile.email);
  const [addressDraft, setAddressDraft] = useState(profile.mailingAddress);
  const [birthdayDraft, setBirthdayDraft] = useState(profile.birthday);

  const [linking, setLinking] = useState(false);
  const [testing, setTesting] = useState(false);

  // Re-sync the editable drafts whenever the stored values change out from under
  // them: the initial load, a contact link populating every field at once, and
  // the on-focus name refresh below.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror stored values into local drafts on external change
    setNameDraft(name);
  }, [name]);
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- mirror stored values into local drafts on external change */
    setPhoneDraft(profile.phone);
    setEmailDraft(profile.email);
    setAddressDraft(profile.mailingAddress);
    setBirthdayDraft(profile.birthday);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [profile.phone, profile.email, profile.mailingAddress, profile.birthday]);

  // Re-read the linked contact when the modal regains focus so an edit made in
  // the Contacts app shows up without a cold start. No-ops when nothing is
  // linked; it only ever syncs the display name (never blanks other fields).
  useFocusEffect(
    useCallback(() => {
      void refreshLinkedContactName();
    }, []),
  );

  const saveName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed === name) return;
    // A manual edit is an explicit override: unlink the contact card so the sync
    // can't later stomp the name the user just typed (matches the old Settings
    // behavior — linked auto-fills, manual wins and detaches).
    if (contactLinked) clearUserContactId();
    setName(trimmed);
  };

  const saveBirthday = () => {
    const trimmed = birthdayDraft.trim();
    if (!trimmed) {
      setBirthday('');
      return;
    }
    const parsed = parseBirthdayInput(trimmed);
    // Ignore unparseable input rather than clobbering a stored birthday.
    if (!parsed) {
      setBirthdayDraft(profile.birthday);
      return;
    }
    setBirthday(formatBirthdayInput(parsed));
  };

  const linkContactCard = async () => {
    if (linking) return;
    setLinking(true);
    const result = await linkMyContactCard();
    setLinking(false);
    if (result.status === 'linked') {
      // Pull the freshly-populated values into the editable drafts.
      const filled = getUserProfile();
      setNameDraft(result.name);
      setPhoneDraft(filled.phone);
      setEmailDraft(filled.email);
      setAddressDraft(filled.mailingAddress);
      setBirthdayDraft(filled.birthday);
      showSuccessToast('Contact card linked');
    } else if (result.status === 'denied') {
      Alert.alert(
        'Contacts access needed',
        result.needsSettings
          ? 'Enable Contacts access for Dunbar in iOS Settings to link your card.'
          : 'Dunbar needs access to your contacts to link your card.',
      );
    }
  };

  const refreshContactCard = async () => {
    await refreshLinkedContactName();
    showSuccessToast('Name refreshed from contact');
  };

  const unlinkContactCard = () => {
    // Unlink keeps every field the user has; it just stops auto-syncing.
    unlinkMyContactCard();
    showSuccessToast('Contact card unlinked');
  };

  const hasName = name.trim().length > 0;

  // Mint a REAL friend-update request for every requestable field, then open the
  // resulting link so the user can preview/fill the form themselves. The mint is
  // best-effort (a no-op while the backend is dormant) and never blocks the open.
  const runTestAssistant = async () => {
    if (testing) return;
    setTesting(true);
    const token = generateFriendUpdateToken();
    const expiresAt = Date.now() + INFO_REQUEST_TTL_MS;
    const link = buildFriendUpdateUrl(token);
    const ownerRef = await getOrCreateAnonId().catch(() => '');
    await mintInfoRequest({
      token,
      ownerRef,
      requesterName: name,
      firstName: firstNameOf(name),
      knownName: name,
      fields: INFO_FIELD_ORDER,
      expiresAt,
    }).catch(() => {});
    await Linking.openURL(link).catch(() => {});
    setTesting(false);
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <View style={styles.avatarWrap}>
          <Avatar
            id={contactId || 'me'}
            initials={initialsFromName(name || '')}
            photoUri={profile.image || undefined}
            size={96}
          />
        </View>

        <Eyebrow style={styles.eyebrow}>Profile</Eyebrow>
        <Display style={styles.headline}>Your details</Display>
        <Muted style={styles.subhead}>
          Used when Dunbar reaches out to your friends for you.
        </Muted>

        <View style={styles.fieldCard}>
          <View style={styles.fieldRow}>
            <Muted style={styles.fieldLabel}>Name</Muted>
            <TextInput
              value={nameDraft}
              onChangeText={setNameDraft}
              onBlur={saveName}
              onSubmitEditing={saveName}
              blurOnSubmit
              placeholder="Add your name"
              placeholderTextColor={c.faintest}
              autoCapitalize="words"
              accessibilityLabel="Name"
              style={styles.fieldInput}
            />
          </View>
          <View style={[styles.fieldRow, styles.fieldDivider]}>
            <Muted style={styles.fieldLabel}>Phone</Muted>
            <TextInput
              value={phoneDraft}
              onChangeText={setPhoneDraft}
              onBlur={() => setPhone(phoneDraft)}
              onSubmitEditing={() => setPhone(phoneDraft)}
              blurOnSubmit
              placeholder="Add phone"
              placeholderTextColor={c.faintest}
              keyboardType="phone-pad"
              accessibilityLabel="Phone"
              style={styles.fieldInput}
            />
          </View>
          <View style={[styles.fieldRow, styles.fieldDivider]}>
            <Muted style={styles.fieldLabel}>Email</Muted>
            <TextInput
              value={emailDraft}
              onChangeText={setEmailDraft}
              onBlur={() => setEmail(emailDraft)}
              onSubmitEditing={() => setEmail(emailDraft)}
              blurOnSubmit
              placeholder="Add email"
              placeholderTextColor={c.faintest}
              keyboardType="email-address"
              autoCapitalize="none"
              accessibilityLabel="Email"
              style={styles.fieldInput}
            />
          </View>
          <View style={[styles.fieldRow, styles.fieldDivider]}>
            <Muted style={styles.fieldLabel}>Address</Muted>
            <TextInput
              value={addressDraft}
              onChangeText={setAddressDraft}
              onBlur={() => setMailingAddress(addressDraft)}
              multiline
              placeholder="Add mailing address"
              placeholderTextColor={c.faintest}
              autoCapitalize="words"
              accessibilityLabel="Mailing address"
              style={[styles.fieldInput, styles.fieldInputMultiline]}
            />
          </View>
          <View style={[styles.fieldRow, styles.fieldDivider]}>
            <Muted style={styles.fieldLabel}>Birthday</Muted>
            <TextInput
              value={birthdayDraft}
              onChangeText={setBirthdayDraft}
              onBlur={saveBirthday}
              onSubmitEditing={saveBirthday}
              blurOnSubmit
              placeholder="M/D/YYYY"
              placeholderTextColor={c.faintest}
              accessibilityLabel="Birthday"
              style={styles.fieldInput}
            />
          </View>
        </View>

        <Eyebrow style={styles.sectionLabel}>Contact card</Eyebrow>
        <View style={styles.fieldCard}>
          <Pressable
            onPress={linkContactCard}
            disabled={linking || contactLinked}
            accessibilityRole="button"
            accessibilityLabel="Link my contact card"
            style={styles.fieldRow}>
            <View style={styles.linkText}>
              <Title style={styles.linkTitle}>Link my contact card</Title>
              <Muted style={styles.linkSub}>
                {contactLinked
                  ? linkedContactMissing
                    ? 'Contact no longer found — keeping your saved details'
                    : 'Auto-filling your details from your contact'
                  : 'Pick your own contact to auto-fill every field, including your photo'}
              </Muted>
            </View>
            <Muted style={styles.linkValue}>
              {contactLinked ? (linking ? 'Linking…' : 'Linked') : linking ? 'Linking…' : 'Link'}
            </Muted>
            {contactLinked ? null : <Body style={styles.chevron}>›</Body>}
          </Pressable>
          {contactLinked ? (
            <View style={[styles.fieldRow, styles.fieldDivider, styles.linkActions]}>
              <Pressable
                onPress={refreshContactCard}
                accessibilityRole="button"
                accessibilityLabel="Refresh from contact"
                style={styles.linkAction}>
                <Body style={styles.linkActionText}>Refresh from contact</Body>
              </Pressable>
              <Pressable
                onPress={unlinkContactCard}
                accessibilityRole="button"
                accessibilityLabel="Unlink contact card"
                style={styles.linkAction}>
                <Body style={[styles.linkActionText, styles.linkActionDanger]}>Unlink</Body>
              </Pressable>
            </View>
          ) : null}
        </View>

        <Eyebrow style={styles.sectionLabel}>Assistant</Eyebrow>
        <Pressable
          onPress={runTestAssistant}
          disabled={!hasName || testing}
          accessibilityRole="button"
          accessibilityLabel="Test Update Information Assistant"
          style={[styles.testBtn, (!hasName || testing) && styles.testBtnDisabled]}>
          <Body style={styles.testBtnText}>
            {testing ? 'Opening…' : 'Test Update Information Assistant'}
          </Body>
        </Pressable>
        <Muted style={styles.testHint}>
          {hasName
            ? 'Opens a live friend-update form for every field so you can preview what your friends see.'
            : 'Add your name first so the assistant can sign the request.'}
        </Muted>
      </Screen>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    avatarWrap: {
      alignItems: 'center',
      marginTop: Spacing.xs,
    },
    eyebrow: {
      marginTop: Spacing.lg,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 8,
    },
    fieldCard: {
      marginTop: Spacing.md,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      overflow: 'hidden',
    },
    fieldRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 15,
      paddingVertical: 12,
    },
    fieldDivider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    fieldLabel: {
      width: 78,
      fontSize: 13,
      color: c.muted,
    },
    fieldInput: {
      flex: 1,
      fontSize: 16,
      color: c.ink,
      paddingVertical: 2,
    },
    fieldInputMultiline: {
      minHeight: 44,
      textAlignVertical: 'top',
    },
    sectionLabel: {
      marginTop: Spacing.xl,
      marginBottom: 10,
    },
    linkText: {
      flex: 1,
      gap: 3,
    },
    linkTitle: {
      fontSize: 15,
    },
    linkSub: {
      fontSize: 12.5,
    },
    linkValue: {
      color: c.muted,
      fontSize: 13,
    },
    chevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
    linkActions: {
      gap: 24,
    },
    linkAction: {
      paddingVertical: 2,
    },
    linkActionText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.accent,
    },
    linkActionDanger: {
      color: c.danger,
    },
    testBtn: {
      alignItems: 'center',
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    testBtnDisabled: {
      opacity: 0.45,
    },
    testBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    testHint: {
      fontSize: 12,
      color: c.faint,
      marginTop: 10,
    },
  });
