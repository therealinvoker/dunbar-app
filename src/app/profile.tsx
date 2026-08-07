import { useFocusEffect, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as SMS from 'expo-sms';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { FamilyMemberPicker, type FamilyMemberChoice } from '@/components/FamilyMemberPicker';
import { Grabber } from '@/components/Grabber';
import { PeoplePicker } from '@/components/PeoplePicker';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import {
  addRelationship,
  createInfoRequest,
  createManualPerson,
  deleteRelationship,
  getPerson,
  getSetting,
  linkRelationship,
  setCircle,
  setSetting,
} from '@/data/repository';
import {
  clearUserContactId,
  refreshLinkedContactName,
  useLinkedContact,
} from '@/hooks/use-linked-contact';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { setSelfPersonId, useSelfPersonId } from '@/hooks/use-self-person';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { usePeople, useRelationships } from '@/hooks/use-dunbar-data';
import {
  getUserProfile,
  linkMyContactCard,
  linkProfileFromPerson,
  refreshMyContactCard,
  unlinkMyContactCard,
  useUserProfile,
} from '@/hooks/use-user-profile';
import { showInfoPill, showSuccessToast } from '@/hooks/use-success-toast';
import { getOrCreateAnonId } from '@/lib/analytics';
import { persistContactPhoto } from '@/lib/avatar-storage';
// The shared self-avatar resolution, extracted to a lib so the Circles "You"
// card can reuse the EXACT same logic without pulling in this screen's native
// import chain. Re-exported below so existing importers of `./profile` keep working.
import { resolveProfileAvatarUri } from '@/lib/profile-avatar';
import { formatBirthdayInput, parseBirthdayInput } from '@/lib/birthday-input';
import { firstNameOf, personalize } from '@/lib/broadcast';
import { isHouseholdLabel } from '@/lib/household';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { initialsFromName } from '@/lib/format';
import {
  buildFriendUpdateUrl,
  buildInfoRequestMessage,
  generateFriendUpdateToken,
  INFO_FIELD_ORDER,
  INFO_REQUEST_TTL_MS,
  infoRequestSubject,
} from '@/lib/info-request';
import { mintInfoRequest } from '@/lib/info-request-sync';

/**
 * Settings ▸ Profile. Native presents it as a slide-up bottom-sheet modal;
 * desktop web presents it as a right-hand SidePanel (mirrors `request-info` and
 * the other Settings sub-screens). Shows the user's own details —
 * avatar, name, phone, email, mailing address, birthday — all editable and
 * persisted. Linking the user's contact card auto-fills every field (including
 * the photo) and keeps the display name in sync; the "Test Dunbar Assistant"
 * action mints a real friend-update request and opens the native SMS/mail
 * composer prefilled with the actual assistant message — addressed to the user
 * themselves — so they receive exactly what their friends would.
 */
/** Settings key holding the id of the reusable "Dunbar Test" round-trip contact. */
const TEST_CONTACT_ID_KEY = 'test_contact_id';

/** The literal, obviously-a-test display name for the round-trip contact. */
const TEST_CONTACT_NAME = 'Dunbar Test';

/**
 * DOM id set on the multiline Address <textarea> (web) so the themed-scrollbar
 * CSS can target it. The address wraps to several lines and the field is a fixed,
 * short height, so it grows a scrollbar — see {@link addressScrollbarCss}.
 */
export const ADDRESS_SCROLL_ID = 'dunbar-profile-address-scroll';

/**
 * Ensure the single, reusable "Dunbar Test" contact exists and lives in the
 * intake ("New Friends") circle so a self-test lands somewhere visible.
 * Reuses the contact across taps via `test_contact_id` — creating a fresh one
 * only when the stored id is missing or the user has deleted it (`hidden`) — so
 * repeated taps never pile up duplicates. Stamps `enteredNewAt` (via `setCircle`)
 * so the intake age-out clock + New-circle placement match a fresh arrival.
 * Best-effort: returns undefined on web/no-db (the caller no-ops the round-trip).
 */
async function ensureTestContact(): Promise<string | undefined> {
  const storedId = await getSetting(TEST_CONTACT_ID_KEY);
  if (storedId) {
    const existing = await getPerson(storedId);
    // A deleted test contact is soft-hidden (`hideContactWithUndo`), so treat a missing
    // OR hidden row as stale and mint a fresh one.
    if (existing && !existing.hidden) return storedId;
  }
  const id = await createManualPerson({ name: TEST_CONTACT_NAME, circle: INTAKE_CIRCLE_KEY });
  if (!id) return undefined;
  await setCircle(id, INTAKE_CIRCLE_KEY);
  await setSetting(TEST_CONTACT_ID_KEY, id);
  return id;
}

export default function Profile() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();

  const { name, setName } = useUserDisplayName();
  const { profile, setPhone, setEmail, setMailingAddress, setBirthday, setImage } = useUserProfile();
  const { contactId, notFound: linkedContactMissing } = useLinkedContact();
  const contactLinked = contactId !== '';

  // Web/desktop only: the user's already-imported people, offered in a picker so
  // they can link THEMSELVES (auto-fill their card) where the native OS contact
  // picker is unavailable. Unused on native (which opens the OS picker instead).
  const people = usePeople();
  const [selfPickerOpen, setSelfPickerOpen] = useState(false);

  // The person the user designated as themselves — the SAME record the "You"
  // circle renders. Its `photoUri` is the sync-surviving inline thumbnail, so it
  // resolves on desktop web even when the persisted `user_profile_image` is a
  // native `contact-avatars/…` file ref that can't (the reported bug).
  const selfPersonId = useSelfPersonId();
  const selfPerson = people.find((p) => p.id === selfPersonId);
  const avatarPhotoUri = resolveProfileAvatarUri(profile.image, selfPerson?.photoUri);

  // The user's own partner/children rows, so this screen can edit the household without needing a
  // `/person/[id]` card to exist (see the Household section below). A linked row's display name
  // comes from the live people list, exactly as the person card resolves it.
  const relationships = useRelationships(selfPersonId ?? '');
  const household = relationships.filter((r) => isHouseholdLabel(r.relationship));
  const peopleById = new Map(people.map((p) => [p.id, p]));
  const [householdAddOpen, setHouseholdAddOpen] = useState(false);

  const [nameDraft, setNameDraft] = useState(name);
  const [phoneDraft, setPhoneDraft] = useState(profile.phone);
  const [emailDraft, setEmailDraft] = useState(profile.email);
  const [addressDraft, setAddressDraft] = useState(profile.mailingAddress);
  const [birthdayDraft, setBirthdayDraft] = useState(profile.birthday);

  const [linking, setLinking] = useState(false);
  const [testing, setTesting] = useState(false);
  // Guards the image picker against double taps while the system sheet is open.
  const [changingPhoto, setChangingPhoto] = useState(false);

  // Routes the self-test email through the user's chosen email app (opening the
  // first-run picker if they haven't chosen one yet), with a system fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();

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

  // Set/replace the profile photo directly from the photo library — the SAME
  // flow the person-detail "Change photo" and message composers use: pick an
  // image, localize it through `persistContactPhoto` (relative `contact-avatars/`
  // path on native so it syncs to desktop; the self-contained `data:` uri on
  // web), then store it as the profile image. Manually setting a photo detaches
  // the linked contact so the card sync can't later stomp it, matching the
  // manual name-edit behavior. Never throws — a cancel/failure is a no-op.
  const changePhoto = async () => {
    if (changingPhoto) return;
    setChangingPhoto(true);
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
      }).catch(() => null);
      const asset = res && !res.canceled ? res.assets?.[0] : undefined;
      if (!asset) return;
      const persisted = await persistContactPhoto(asset.uri, 'user').catch(() => undefined);
      const persistedUri = persisted ?? asset.uri;
      if (contactLinked) clearUserContactId();
      setImage(persistedUri);
    } finally {
      setChangingPhoto(false);
    }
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
    // Desktop web has no OS contact picker (expo-contacts is native-only, so
    // `linkMyContact` returns `unavailable` in the browser/Electron webview).
    // Instead, let the user pick THEMSELVES out of the people they've already
    // imported and auto-fill their card from that local record. With no imported
    // people yet, fall back to guidance pointing at the editable fields above.
    // Native (iOS/Android) is untouched and still opens the OS picker below.
    if (Platform.OS === 'web') {
      if (people.length === 0) {
        // Neutral guidance, not a confirmation — an Info pill.
        showInfoPill('No imported people yet — add your details above, or import your contacts first.');
        return;
      }
      setSelfPickerOpen(true);
      return;
    }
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

  // Web/desktop: the user picked themselves from their imported people. Fill the
  // whole profile from that local record (name/phone/email/address/birthday/photo
  // — whatever it carries) and mirror the freshly-stored values into the editable
  // drafts, exactly like the native link outcome does above.
  const linkFromPerson = (person: Person) => {
    setSelfPickerOpen(false);
    linkProfileFromPerson(person);
    // Remember WHICH imported person is the user, so the fixed "You" column on
    // the desktop circles board can show them and open their `/person/[id]`
    // detail with the exact same navigation every other profile card uses.
    setSelfPersonId(person.id);
    const filled = getUserProfile();
    setNameDraft(person.name);
    setPhoneDraft(filled.phone);
    setEmailDraft(filled.email);
    setAddressDraft(filled.mailingAddress);
    setBirthdayDraft(filled.birthday);
    showSuccessToast('Contact card linked');
  };

  // Add a household member to the user's OWN card. A LINKED pick goes through linkRelationship so
  // the reciprocal row lands on the other person's card too (and so the Assistant can recognise
  // them); a typed name keeps the same free-text behaviour the person card has.
  const addHouseholdMember = (choice: FamilyMemberChoice) => {
    setHouseholdAddOpen(false);
    if (!selfPersonId) return;
    if (choice.relatedPersonId) {
      void linkRelationship(selfPersonId, choice.relatedPersonId, choice.relationship);
    } else {
      void addRelationship(selfPersonId, {
        name: choice.name,
        relationship: choice.relationship,
        birthday: choice.birthday,
        source: 'manual',
      });
    }
  };

  const refreshContactCard = async () => {
    // Re-fetch the full contact (including the photo) and re-apply every field
    // to the profile — the on-change effects above pull the refreshed values
    // into the editable drafts.
    await refreshMyContactCard();
    showSuccessToast('Refreshed from contact');
  };

  const unlinkContactCard = () => {
    // Unlink keeps every field the user has; it just stops auto-syncing.
    unlinkMyContactCard();
    showSuccessToast('Contact card unlinked');
  };

  const hasName = name.trim().length > 0;

  // Best-effort degrade for the Simulator (no Messages/Mail app): open the
  // sms:/mailto: scheme with the body/subject baked into the query, matching how
  // use-reach-out falls back off expo-sms/expo-mail-composer. Warns rather than
  // silently failing when nothing can handle the scheme.
  const openViaScheme = async (scheme: 'sms' | 'mailto', value: string, body: string) => {
    const query =
      scheme === 'mailto'
        ? `?subject=${encodeURIComponent(infoRequestSubject(name))}&body=${encodeURIComponent(body)}`
        : `?body=${encodeURIComponent(body)}`;
    const url = `${scheme}:${value}${query}`;
    const ok = await Linking.canOpenURL(url).catch(() => false);
    if (!ok) {
      Alert.alert("Messaging isn't available here", 'Try this on a real device.');
      return;
    }
    await Linking.openURL(url).catch(() => {});
  };

  // Compose a REAL assistant information-request — the same templated message a
  // friend receives, personalized with the user's own first name and carrying a
  // freshly-minted request link — and open the native composer prefilled with it,
  // addressed to the user's OWN phone/email so it's a self-test they actually
  // receive. Prefers SMS (expo-sms) when a phone is on file, else email
  // (expo-mail-composer); with neither, opens a composer with no recipient so the
  // user can enter one. The mint is best-effort (a no-op while the backend is
  // dormant) and never blocks the composer.
  const runTestAssistant = async () => {
    if (testing) return;
    setTesting(true);
    try {
      const token = generateFriendUpdateToken();
      const expiresAt = Date.now() + INFO_REQUEST_TTL_MS;
      const link = buildFriendUpdateUrl(token);
      const ownerRef = await getOrCreateAnonId().catch(() => '');

      const phone = profile.phone.trim();
      const email = profile.email.trim();

      // Make the self-test a REAL, visible round-trip: ensure the reusable
      // "Dunbar Test" contact exists in the New Friends circle and open a LOCAL
      // info request against it, tracked exactly like a real request so the
      // foreground poller (`pullInfoRequestAnswers`) applies the friend's answer
      // to it. Each tap mints a fresh token/request row against the same contact.
      // Medium follows the channel the assistant message goes out on: text when a
      // phone is on file, else email. Best-effort — a DB hiccup (or web/no-db)
      // must never block the composer, so failures are swallowed.
      const testContactId = await ensureTestContact().catch(() => undefined);
      if (testContactId) {
        await createInfoRequest({
          personId: testContactId,
          token,
          fields: INFO_FIELD_ORDER,
          medium: phone ? 'text' : 'email',
          expiresAt,
        }).catch(() => {});
      }

      await mintInfoRequest({
        token,
        ownerRef,
        requesterName: name,
        firstName: firstNameOf(name),
        knownName: name,
        fields: INFO_FIELD_ORDER,
        expiresAt,
        // Flag the backend copy as a self-test so the website can special-case it.
        test: true,
      }).catch(() => {});

      const body = personalize(
        buildInfoRequestMessage({ userName: name, fields: INFO_FIELD_ORDER, link }),
        name,
      );

      if (phone) {
        const available = await SMS.isAvailableAsync().catch(() => false);
        if (available) await SMS.sendSMSAsync([phone], body).catch(() => {});
        else await openViaScheme('sms', phone, body);
      } else if (email) {
        // Email goes through the chosen email app (first-run picker fires here).
        await composeEmail({ to: email, subject: infoRequestSubject(name), body });
      } else {
        // No self contact detail on file — open a composer with no recipient so
        // the user can type one in, preferring SMS then the chosen email app.
        const smsAvailable = await SMS.isAvailableAsync().catch(() => false);
        if (smsAvailable) {
          await SMS.sendSMSAsync([], body).catch(() => {});
        } else {
          await composeEmail({ to: '', subject: infoRequestSubject(name), body });
        }
      }

      // Send the user to where the test landed: dismiss this Profile modal back
      // onto the Circles tab, focused on the intake ("New Friends") page so the
      // freshly-created "Dunbar Test" contact is immediately visible (the Circles
      // screen reads the `focus` param and animates to that page). Once the user
      // submits the friend-update form and reopens the app, the existing poll →
      // `applyInfoRequestAnswer` path fills the contact's fields in place.
      if (testContactId) {
        router.dismissTo({ pathname: '/(tabs)/circles', params: { focus: INTAKE_CIRCLE_KEY } });
      }
    } finally {
      setTesting(false);
    }
  };

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <View style={styles.avatarWrap}>
          <Pressable
            onPress={changePhoto}
            disabled={changingPhoto}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={profile.image ? 'Change photo' : 'Add photo'}>
            <Avatar
              id={contactId || 'me'}
              initials={initialsFromName(name || '')}
              photoUri={avatarPhotoUri}
              size={96}
            />
          </Pressable>
          <Pressable
            onPress={changePhoto}
            disabled={changingPhoto}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={profile.image ? 'Change photo' : 'Add photo'}
            style={[styles.changePhotoBtn, changingPhoto && styles.changePhotoBtnDisabled]}>
            <Body style={styles.changePhotoText}>
              {changingPhoto ? 'Opening…' : profile.image ? 'Change photo' : 'Add photo'}
            </Body>
          </Pressable>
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
            {/* The multiline address renders as a <textarea> on web; its scrollbar
                would otherwise fall back to the OS light default (a white bar over
                the dark surface). Theme it to the active palette (web only) with
                the same token-driven, id-scoped mechanism the conversation list /
                starter picker use. No-op on native, where the OS draws the bar. */}
            {Platform.OS === 'web' ? <style>{addressScrollbarCss(c)}</style> : null}
            <TextInput
              id={ADDRESS_SCROLL_ID}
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

        {/* HOUSEHOLD — the user's own partner/children, on their own card. This is the ONE place
            the You card is editable when the user has no designated self person (the Circles You
            card routes here rather than to `/person/[id]`), and it is where the Assistant's
            pre-scan household prompt sends them to revisit their answer. The rows written here are
            real links, so the Assistant can read them back and stop offering a spouse as some other
            contact's relative. */}
        <Eyebrow style={styles.sectionLabel}>Household</Eyebrow>
        <View style={styles.fieldCard}>
          {selfPersonId ? (
            <>
              {household.map((rel, i) => (
                <View key={rel.id} style={[styles.fieldRow, i > 0 && styles.fieldDivider]}>
                  <View style={styles.linkText}>
                    <Title style={styles.linkTitle}>
                      {peopleById.get(rel.relatedPersonId ?? '')?.name ?? rel.name}
                    </Title>
                    <Muted style={styles.linkSub}>{rel.relationship}</Muted>
                  </View>
                  <Pressable
                    onPress={() => void deleteRelationship(rel.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${rel.name} from your household`}
                    style={styles.linkAction}>
                    <Body style={[styles.linkActionText, styles.linkActionDanger]}>Remove</Body>
                  </Pressable>
                </View>
              ))}
              <Pressable
                onPress={() => setHouseholdAddOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Add household member"
                style={[styles.fieldRow, household.length > 0 && styles.fieldDivider]}>
                <View style={styles.linkText}>
                  <Title style={styles.linkTitle}>＋ Household member</Title>
                  <Muted style={styles.linkSub}>Your partner and your kids</Muted>
                </View>
              </Pressable>
            </>
          ) : (
            <View style={styles.fieldRow}>
              <Muted style={styles.linkSub}>
                Link your contact card above first, so we know which person is you.
              </Muted>
            </View>
          )}
        </View>

        <Eyebrow style={styles.sectionLabel}>Assistant</Eyebrow>
        <Pressable
          onPress={runTestAssistant}
          disabled={!hasName || testing}
          accessibilityRole="button"
          accessibilityLabel="Test Dunbar Assistant"
          style={[styles.testBtn, (!hasName || testing) && styles.testBtnDisabled]}>
          <Body style={styles.testBtnText}>{testing ? 'Opening…' : 'Test Dunbar Assistant'}</Body>
        </Pressable>
        <Muted style={styles.testHint}>
          {hasName
            ? 'Sends the real assistant message — with a live update link — to yourself, so you can see exactly what your friends receive.'
            : 'Add your name first so the assistant can sign the request.'}
        </Muted>
      </Screen>
      <FamilyMemberPicker
        visible={householdAddOpen}
        people={people}
        excludePersonId={selfPersonId ?? ''}
        onSubmit={addHouseholdMember}
        onCancel={() => setHouseholdAddOpen(false)}
      />
      {emailClientPicker}
    </View>
  );

  // Desktop web: present as a right-hand SidePanel instead of a bottom sheet;
  // native keeps the slide-up bottom-sheet route exactly as before.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Profile">
        {content}
        <PeoplePicker
          visible={selfPickerOpen}
          onClose={() => setSelfPickerOpen(false)}
          onSelect={linkFromPerson}
          title="Your contact card"
          heading="Which one is you?"
          subtitle="Pick yourself from your imported people to auto-fill every field."
          emptyText="No imported people to link."
          label="Link my contact card"
        />
      </SidePanel>
    );
  }

  return content;
}

/**
 * Themed-scrollbar CSS for the multiline Address <textarea> (WEB ONLY), reusing
 * the SAME mechanism as the conversation list (`conversationScrollbarCss`), the
 * conversation-starter list, and the Circles board scrollers: the STANDARD
 * `scrollbar-width` / `scrollbar-color` (honored by the desktop Electron/Chromium
 * shell and Firefox) PLUS the `::-webkit-scrollbar` pseudo-elements for older
 * WebKit. Token-driven — a thin `borderStrong` thumb on a transparent track with
 * a `muted` hover — so it FOLLOWS the active light/dark palette (a subtle
 * translucent bar in both modes) instead of the OS light default. Scoped to the
 * field by its DOM id so it never touches other scrollers.
 */
export function addressScrollbarCss(c: Palette): string {
  const sel = `#${ADDRESS_SCROLL_ID}`;
  return `
${sel} {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
${sel}::-webkit-scrollbar { width: 10px; height: 10px; }
${sel}::-webkit-scrollbar-track { background: transparent; }
${sel}::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
${sel}::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
${sel}::-webkit-scrollbar-corner { background: transparent; }
`;
}

export { resolveProfileAvatarUri };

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
      gap: Spacing.sm,
    },
    changePhotoBtn: {
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    changePhotoBtnDisabled: {
      opacity: 0.45,
    },
    changePhotoText: {
      color: c.ink,
      fontSize: 13,
      fontWeight: '700',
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
