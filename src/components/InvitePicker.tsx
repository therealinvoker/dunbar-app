import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Linking,
  type ListRenderItemInfo,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { SidePanel } from '@/components/SidePanel';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { recordInviteSent } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useThemedStyles } from '@/hooks/use-theme';
import { captureEvent, getOrCreateAnonId } from '@/lib/analytics';
import { formatPhonePretty } from '@/lib/format';
import {
  buildInviteUrl,
  buildMailtoUrl,
  buildSmsUrl,
  INVITE_SUBJECT,
  inviteMessage,
} from '@/lib/invite';

type Props = {
  visible: boolean;
  onClose: () => void;
};

/** The two channels an invite can be launched through. */
type InviteChannel = 'text' | 'email';

/** Fixed row height so the (potentially 4000+) contact list can use getItemLayout. */
const SEARCH_ROW_HEIGHT = 62;

const keyOf = (p: Person) => p.id;

const getRowLayout = (_: ArrayLike<Person> | null | undefined, index: number) => ({
  length: SEARCH_ROW_HEIGHT,
  offset: SEARCH_ROW_HEIGHT * index,
  index,
});

/**
 * A full-screen picker for inviting a friend to Dunbar. Searches the user's
 * people (name, case-insensitive; also email/phone), then launches a prefilled
 * Text or Email invite. Modeled on the cross-circle search in `circles.tsx`
 * (deferred filter + memoized rows + getItemLayout) so it stays snappy on very
 * large address books.
 */
export function InvitePicker({ visible, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const displayName = useDisplayName();
  const people = usePeople();

  const [query, setQuery] = useState('');
  // Set when the tapped friend has BOTH a phone and an email — we ask which.
  const [choosing, setChoosing] = useState<Person | null>(null);
  // Drives the transient "Copied ✓" confirmation on the copy-link action.
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear a pending revert timer on unmount so it can never setState afterward.
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  // Defer the heavy filter so each keystroke stays responsive on big lists.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  const results = useMemo(() => {
    if (!q) return people;
    return people.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.email ? p.email.toLowerCase().includes(q) : false) ||
        (p.phone ? p.phone.toLowerCase().includes(q) : false),
    );
  }, [people, q]);

  const close = useCallback(() => {
    setQuery('');
    setChoosing(null);
    onClose();
  }, [onClose]);

  // Copy the referral-tagged invite link (same source of truth as the Text/Email
  // launches above) to the clipboard. OTA-safe: `expo-clipboard` is already part
  // of the shipped native build. Confirmation is the inline "Copied ✓" label flip
  // (reverting after a short window), so we deliberately don't raise a toast too.
  const copyInviteLink = useCallback(async () => {
    const ref = await getOrCreateAnonId();
    await Clipboard.setStringAsync(buildInviteUrl(ref));
    setCopied(true);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 1500);
  }, []);

  // Open the native composer with a prefilled invite. Counts the invite (persist
  // + analytics) ONLY when the composer actually launches.
  const launch = useCallback(
    async (person: Person, channel: InviteChannel) => {
      const value = channel === 'text' ? person.phone : person.email;
      if (!value) return;

      const ref = await getOrCreateAnonId();
      const link = buildInviteUrl(ref);
      const body = inviteMessage(link);
      const url =
        channel === 'text' ? buildSmsUrl(value, body) : buildMailtoUrl(value, INVITE_SUBJECT, body);

      // Check we can hand off first. On the simulator there's no Messages/Mail
      // app, so surface a clear Alert instead of failing silently.
      const ok = await Linking.canOpenURL(url).catch(() => false);
      if (!ok) {
        Alert.alert(
          channel === 'text' ? "Texting isn't available here" : "Email isn't available here",
          'Try this on a real device to send your invite.',
        );
        return;
      }
      const opened = await Linking.openURL(url)
        .then(() => true)
        .catch(() => false);
      if (!opened) return;

      // Count only real launches, and bump the reactive count on the card.
      void recordInviteSent();
      // PRIVACY: never send the invited friend's name/phone/email to analytics —
      // only the channel + platform/app version.
      void captureEvent('invite_sent', {
        platform: Platform.OS,
        app_version: Constants.expoConfig?.version,
        channel,
      });
      close();
    },
    [close],
  );

  const onSelect = useCallback(
    (person: Person) => {
      const hasPhone = !!person.phone?.trim();
      const hasEmail = !!person.email?.trim();
      if (!hasPhone && !hasEmail) {
        Alert.alert(
          'No phone or email on file',
          `We don't have a way to reach ${person.name} yet. Add a phone number or email on their profile, then invite them.`,
        );
        return;
      }
      if (hasPhone && hasEmail) {
        setChoosing(person);
        return;
      }
      void launch(person, hasPhone ? 'text' : 'email');
    },
    [launch],
  );

  const renderRow = useCallback(
    (info: ListRenderItemInfo<Person>) => <InviteRow person={info.item} onSelect={onSelect} />,
    [onSelect],
  );

  const chooseChannel = useCallback(
    (channel: InviteChannel) => {
      const person = choosing;
      setChoosing(null);
      if (person) void launch(person, channel);
    },
    [choosing, launch],
  );

  const content = (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.md }]}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Eyebrow>Invite a friend</Eyebrow>
          <Title style={styles.headerTitle}>Who came to mind?</Title>
        </View>
        <Pressable
          onPress={close}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Close">
          <Text style={styles.close}>✕</Text>
        </Pressable>
      </View>

      <View style={styles.searchWrap}>
        <View style={styles.search}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search your people"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={styles.searchInput}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Clear search">
              <Text style={styles.searchClear}>✕</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <Pressable
        onPress={copyInviteLink}
        accessibilityRole="button"
        accessibilityLabel={copied ? 'Invite link copied' : 'Copy invite link'}
        style={styles.copyLink}>
        <Text style={styles.copyLinkIcon}>⧉</Text>
        <View style={styles.copyLinkText}>
          <Title style={styles.copyLinkTitle}>
            {copied ? 'Copied ✓' : 'Copy invite link'}
          </Title>
          <Muted style={styles.copyLinkSub}>Paste it anywhere to share Dunbar</Muted>
        </View>
      </Pressable>

      <FlatList
        data={results}
        keyExtractor={keyOf}
        renderItem={renderRow}
        getItemLayout={getRowLayout}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={9}
        removeClippedSubviews
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: Spacing.xxl + insets.bottom },
        ]}
        ListEmptyComponent={
          <Muted style={styles.empty}>
            {q ? `No matches for “${query.trim()}”.` : 'No people yet.'}
          </Muted>
        }
      />

      {/* Channel chooser for friends reachable by both text and email. Rendered
          inline (not a nested Modal) to avoid nested-modal quirks. */}
      {choosing ? (
        <View style={styles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setChoosing(null)}
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
          />
          <View style={[styles.sheetWrap, { paddingBottom: Spacing.md + insets.bottom }]}>
            <View style={styles.sheet}>
              <Title style={styles.sheetHeading}>{`Invite ${displayName(choosing.name)} by…`}</Title>
              <Pressable style={styles.sheetOption} onPress={() => chooseChannel('text')}>
                <Title style={styles.sheetOptionText}>Text</Title>
                {choosing.phone ? (
                  <Muted style={styles.sheetOptionMeta} numberOfLines={1}>
                    {formatPhonePretty(choosing.phone)}
                  </Muted>
                ) : null}
              </Pressable>
              <Pressable style={styles.sheetOption} onPress={() => chooseChannel('email')}>
                <Title style={styles.sheetOptionText}>Email</Title>
                {choosing.email ? (
                  <Muted style={styles.sheetOptionMeta} numberOfLines={1}>
                    {choosing.email}
                  </Muted>
                ) : null}
              </Pressable>
              <Pressable
                onPress={() => setChoosing(null)}
                style={styles.sheetCancel}
                hitSlop={6}>
                <Body style={styles.sheetCancelText}>Cancel</Body>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );

  // Desktop web: present as a right-hand SidePanel instead of a full-screen
  // slide-up modal; native keeps the slide-in Modal exactly as before.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible={visible} onClose={close} label="Invite a friend">
        {content}
      </SidePanel>
    );
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      {content}
    </Modal>
  );
}

/**
 * A single searchable contact row: avatar + name + a hint of which channels are
 * available. Memoized so re-filtering on each keystroke only re-renders rows
 * whose data changed.
 */
const InviteRow = memo(function InviteRow({
  person,
  onSelect,
}: {
  person: Person;
  onSelect: (p: Person) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const hasPhone = !!person.phone?.trim();
  const hasEmail = !!person.email?.trim();
  const hint =
    hasPhone && hasEmail
      ? 'Text or email'
      : hasPhone
        ? 'Text'
        : hasEmail
          ? 'Email'
          : 'No phone or email';
  const reachable = hasPhone || hasEmail;
  return (
    <Pressable
      style={styles.row}
      onPress={() => onSelect(person)}
      accessibilityRole="button"
      accessibilityLabel={`Invite ${person.name}`}>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={40} />
      <View style={styles.rowText}>
        <Title style={styles.rowName} numberOfLines={1}>
          {displayName(person.name)}
        </Title>
        <Muted style={[styles.rowHint, !reachable && styles.rowHintEmpty]} numberOfLines={1}>
          {hint}
        </Muted>
      </View>
      <Body style={styles.rowChevron}>›</Body>
    </Pressable>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.md,
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.md,
    },
    headerText: {
      flex: 1,
      gap: 4,
    },
    headerTitle: {
      fontSize: 20,
    },
    close: {
      fontSize: 16,
      fontWeight: '700',
      color: c.faint,
      paddingTop: 2,
    },
    searchWrap: {
      paddingHorizontal: Spacing.xl,
      marginBottom: Spacing.md,
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    searchIcon: {
      fontSize: 17,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchInput: {
      flex: 1,
      paddingVertical: 11,
      fontSize: 15,
      color: c.ink,
    },
    searchClear: {
      fontSize: 14,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    copyLink: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: Spacing.xl,
      marginBottom: Spacing.md,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    copyLinkIcon: {
      fontSize: 17,
      color: c.accent,
    },
    copyLinkText: {
      flex: 1,
      gap: 2,
    },
    copyLinkTitle: {
      fontSize: 15,
      color: c.accent,
    },
    copyLinkSub: {
      fontSize: 12,
      color: c.muted,
    },
    listContent: {
      paddingHorizontal: Spacing.xl,
    },
    row: {
      height: SEARCH_ROW_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    rowName: {
      fontSize: 15,
    },
    rowHint: {
      fontSize: 12,
    },
    rowHintEmpty: {
      color: c.faintest,
    },
    rowChevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
    empty: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13.5,
    },
    overlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.md,
      gap: 6,
    },
    sheetHeading: {
      fontSize: 16,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
    sheetOption: {
      paddingVertical: 12,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      gap: 2,
    },
    sheetOptionText: {
      fontSize: 15,
    },
    sheetOptionMeta: {
      fontSize: 12,
    },
    sheetCancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 4,
    },
    sheetCancelText: {
      color: c.muted,
      fontWeight: '600',
    },
  });
