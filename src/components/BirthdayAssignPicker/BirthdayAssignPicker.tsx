import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { SidePanel } from '@/components/SidePanel';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { setBirthday } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useThemedStyles } from '@/hooks/use-theme';
import {
  type BirthdayDraftResult,
  daysInMonth,
  describeBirthdayEdit,
  normalizeBirthdayDraft,
  rankBirthdayMatches,
} from '@/lib/birthday-assign';
import { formatBirthday } from '@/lib/birthday-input';

type Props = {
  visible: boolean;
  onClose: () => void;
};

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Every day a 31-day month can offer; the grid slices this to the month's real length. */
const ALL_DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/**
 * RN Web renders `TextInput` as a native `<input>`, which matches
 * `:focus-visible` even on a mouse click / autofocus — so the app-wide amber
 * focus ring paints a harsh box around the field. Strip it (matching
 * PeoplePicker / FamilyMemberPicker) and let the input's own border be the only
 * chrome. No-op off web.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

/** User-facing copy for each way a draft can fail to normalize. */
function draftError(result: BirthdayDraftResult, month: number | null): string | null {
  if (result.ok) return null;
  switch (result.reason) {
    case 'incomplete':
      return 'Pick a month and a day.';
    case 'bad-year':
      return 'Enter a four-digit birth year, or leave it blank.';
    case 'day-out-of-range':
      return month === 2
        ? "That year doesn't have a February 29 — pick another day or clear the year."
        : "That day doesn't exist in the month you picked.";
  }
}

/**
 * "Add a birthday": search your existing friends by name, then attach a
 * birthday to the one you picked. The gap this fills is the fast path from "I
 * know a name" to "birthday saved" — the person card has always been able to
 * edit a birthday, but only once you'd already navigated to that person.
 *
 * Step 1 is a live type-ahead over the reactive people list, reusing the shared
 * `personMatchesQuery` (so the searched fields match every other friend-search
 * surface) through `rankBirthdayMatches`, which also seeds the blank query with
 * the friends still missing a birthday. Step 2 is a month + day grid with an
 * OPTIONAL year — plain `Pressable`s rather than a platform date picker, so it
 * renders and behaves identically on native and in the desktop web bundle, and
 * so a year-less birthday (the common case) is expressible at all.
 *
 * Saving writes through `repository.setBirthday`, the same gateway the person
 * card uses, so the change bumps the reactive store, reschedules the birthday
 * reminders, and rides the normal device-sync path. A friend who ALREADY has a
 * birthday is prefilled and presented as an explicit edit (never a silent
 * overwrite), and can have it cleared.
 */
export function BirthdayAssignPicker({ visible, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const people = usePeople();
  const displayName = useDisplayName();

  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Person | null>(null);
  const [month, setMonth] = useState<number | null>(null);
  const [day, setDay] = useState<number | null>(null);
  const [year, setYear] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Defer the filter so each keystroke stays responsive on a large roster (the
  // repo's search pattern — see the global Search overlay / invite type-ahead).
  const deferredQuery = useDeferredValue(query);
  const matches = useMemo(
    () => rankBirthdayMatches(people, deferredQuery),
    [people, deferredQuery],
  );

  // The picked friend re-read from the LIVE list, so the shown "current"
  // birthday reflects a write that landed while the picker was open.
  const person = useMemo(
    () => (picked ? (people.find((p) => p.id === picked.id) ?? picked) : null),
    [people, picked],
  );
  const existing = person?.birthday;

  const reset = useCallback(() => {
    setQuery('');
    setPicked(null);
    setMonth(null);
    setDay(null);
    setYear('');
    setError(null);
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  // Prefill from the friend's stored birthday so an existing value is edited in
  // place rather than re-entered from scratch.
  const choose = useCallback((next: Person) => {
    setPicked(next);
    setMonth(next.birthday?.month ?? null);
    setDay(next.birthday?.day ?? null);
    setYear(next.birthday?.year ? String(next.birthday.year) : '');
    setError(null);
  }, []);

  // Changing the month can strand a day the new month doesn't have (Jan 31 →
  // Feb); drop it so the user re-picks rather than silently landing on Feb 28.
  const chooseMonth = useCallback(
    (next: number) => {
      setMonth(next);
      setError(null);
      if (day != null && day > daysInMonth(next)) setDay(null);
    },
    [day],
  );

  const save = useCallback(() => {
    if (!person) return;
    const result = normalizeBirthdayDraft({ month, day, year });
    if (!result.ok) {
      setError(draftError(result, month));
      return;
    }
    // An unchanged date needs no write — skip it rather than churn the store and
    // reschedule every reminder for nothing.
    if (describeBirthdayEdit(existing, result.value) !== 'unchanged') {
      void setBirthday(person.id, result.value);
    }
    close();
  }, [person, month, day, year, existing, close]);

  const clear = useCallback(() => {
    if (!person) return;
    void setBirthday(person.id, null);
    close();
  }, [person, close]);

  const header = (
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Eyebrow>Birthdays</Eyebrow>
        <Title style={styles.headerTitle}>
          {person ? `${displayName(person.name)}’s birthday` : 'Add a birthday'}
        </Title>
        <Muted style={styles.headerSub}>
          {person
            ? existing
              ? `Currently ${formatBirthday(existing)}. Pick a new date to change it.`
              : 'Pick a month and day. The year is optional.'
            : 'Search your friends, then pick their date.'}
        </Muted>
      </View>
      <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
        <Text style={styles.close}>✕</Text>
      </Pressable>
    </View>
  );

  const whoStep = (
    <>
      <View style={styles.searchWrap}>
        <View style={styles.search}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search your friends"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="words"
            autoComplete="off"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="search"
            accessibilityLabel="Search your friends"
            style={[styles.searchInput, webInputNoOutline]}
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

      {matches.length === 0 ? (
        <Muted style={styles.empty}>
          {query.trim()
            ? `No friends match “${query.trim()}”.`
            : 'Everyone in your circles already has a birthday saved. Search to change one.'}
        </Muted>
      ) : (
        <>
          {query.trim() ? null : (
            <Muted style={styles.listHint}>Friends without a birthday yet</Muted>
          )}
          <View style={styles.rows}>
            {matches.map((match) => (
              <MatchRow key={match.id} person={match} onChoose={choose} />
            ))}
          </View>
        </>
      )}
    </>
  );

  const dateStep = person ? (
    <>
      <Eyebrow style={styles.fieldLabel}>Month</Eyebrow>
      <View style={styles.chips}>
        {MONTHS.map((name, i) => {
          const value = i + 1;
          const on = month === value;
          return (
            <Pressable
              key={name}
              onPress={() => chooseMonth(value)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={name}
              style={[styles.chip, on && styles.chipOn]}>
              <Body style={[styles.chipText, on && styles.chipTextOn]}>{name.slice(0, 3)}</Body>
            </Pressable>
          );
        })}
      </View>

      <Eyebrow style={styles.fieldLabel}>Day</Eyebrow>
      {month == null ? (
        <Muted style={styles.fieldHint}>Pick a month first.</Muted>
      ) : (
        <View style={styles.chips}>
          {ALL_DAYS.slice(0, daysInMonth(month)).map((value) => {
            const on = day === value;
            return (
              <Pressable
                key={value}
                onPress={() => {
                  setDay(value);
                  setError(null);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`Day ${value}`}
                style={[styles.dayChip, on && styles.chipOn]}>
                <Body style={[styles.chipText, on && styles.chipTextOn]}>{value}</Body>
              </Pressable>
            );
          })}
        </View>
      )}

      <Eyebrow style={styles.fieldLabel}>Year</Eyebrow>
      <TextInput
        value={year}
        onChangeText={(text) => {
          setYear(text);
          setError(null);
        }}
        placeholder="Optional, e.g. 1990"
        placeholderTextColor={styles.searchPlaceholder.color}
        keyboardType="number-pad"
        autoComplete="off"
        maxLength={4}
        accessibilityLabel="Birth year (optional)"
        style={[styles.yearInput, webInputNoOutline]}
      />

      {error ? <Body style={styles.error}>{error}</Body> : null}

      <Pressable
        onPress={save}
        accessibilityRole="button"
        accessibilityLabel={existing ? 'Update birthday' : 'Save birthday'}
        style={styles.primary}>
        <Body style={styles.primaryText}>{existing ? 'Update birthday' : 'Save birthday'}</Body>
      </Pressable>

      <View style={styles.footerRow}>
        <Pressable
          onPress={() => setPicked(null)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Back to search"
          style={styles.secondary}>
          <Body style={styles.secondaryText}>Back</Body>
        </Pressable>
        {existing ? (
          <Pressable
            onPress={clear}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${displayName(person.name)}’s birthday`}
            style={styles.secondary}>
            <Body style={styles.dangerText}>Remove birthday</Body>
          </Pressable>
        ) : null}
      </View>
    </>
  ) : null;

  const content = (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.md }]}>
      {header}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Spacing.xxl + insets.bottom },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}>
        {person ? dateStep : whoStep}
      </ScrollView>
    </View>
  );

  // Desktop web: a right-hand SidePanel; native keeps a slide-up Modal (matching
  // PeoplePicker, the other full-roster search surface).
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible={visible} onClose={close} label="Add a birthday">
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
 * One type-ahead result. The avatar plus a detail line (their stored birthday
 * when they have one, else the contact points on file) is what disambiguates two
 * friends who share a name, and the row's label says up front whether tapping
 * adds or edits.
 */
function MatchRow({ person, onChoose }: { person: Person; onChoose: (p: Person) => void }) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();

  const name = displayName(person.name);
  const handle = person.phone?.trim() || person.email?.trim() || '';
  const detail = person.birthday
    ? `🎂 ${formatBirthday(person.birthday)}`
    : handle || 'No birthday yet';
  // The detail rides in the label too, so two friends who share a name are
  // distinguishable by ear as well as by the avatar/handle on screen.
  const label = person.birthday
    ? `Edit ${name}’s birthday, ${detail}`
    : handle
      ? `Add a birthday for ${name}, ${handle}`
      : `Add a birthday for ${name}`;

  return (
    <Pressable
      onPress={() => onChoose(person)}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.row}>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={38} />
      <View style={styles.rowText}>
        <Title style={styles.rowName} numberOfLines={1}>
          {name}
        </Title>
        <Muted style={styles.rowDetail} numberOfLines={1}>
          {detail}
        </Muted>
      </View>
      <Body style={styles.rowChevron}>›</Body>
    </Pressable>
  );
}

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
    headerSub: {
      fontSize: 13,
      marginTop: 2,
    },
    close: {
      fontSize: 16,
      fontWeight: '700',
      color: c.faint,
      paddingTop: 2,
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: Spacing.xl,
    },
    searchWrap: {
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
    listHint: {
      fontSize: 12.5,
      marginBottom: 6,
    },
    rows: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 11,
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
    rowDetail: {
      fontSize: 12,
    },
    rowChevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
    empty: {
      marginTop: Spacing.lg,
      fontSize: 13.5,
    },
    fieldLabel: {
      marginTop: Spacing.lg,
      marginBottom: 8,
    },
    fieldHint: {
      fontSize: 13,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    // Days are a dense 31-cell grid, so they get a fixed square footprint rather
    // than the month pills' text-width padding.
    dayChip: {
      width: 42,
      alignItems: 'center',
      paddingVertical: 9,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    chipTextOn: {
      color: c.white,
    },
    yearInput: {
      alignSelf: 'flex-start',
      minWidth: 140,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      fontSize: 15,
      color: c.ink,
    },
    error: {
      marginTop: Spacing.md,
      fontSize: 13,
      color: c.danger,
    },
    primary: {
      alignItems: 'center',
      marginTop: Spacing.xl,
      paddingVertical: 13,
      borderRadius: Radius.md,
      backgroundColor: c.ink,
    },
    primaryText: {
      fontSize: 15,
      fontWeight: '700',
      color: c.surface,
    },
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    secondary: {
      paddingVertical: 12,
    },
    secondaryText: {
      fontWeight: '600',
      color: c.muted,
    },
    dangerText: {
      fontWeight: '600',
      color: c.danger,
    },
  });
