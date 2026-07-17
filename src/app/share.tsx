import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Image, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useCircles, useThemedStyles } from '@/hooks/use-theme';
import { firstParam, shareBodyText } from '@/lib/share-intent';

/** How many matching people to surface at once, so the list stays scannable. */
const MAX_PEOPLE_RESULTS = 8;

/**
 * The recipient picker shown when content is shared INTO Dunbar from the iOS
 * share sheet. Presents a search field over the list of circles (with member
 * counts) AND individual people. Picking a circle opens Message-all
 * (`/message-circle`); picking a person opens the single-recipient composer
 * (`/message-person`). Either is pre-populated with the shared content — the
 * image as the compose photo and/or the text/url as the message body. Reached
 * via `useShareIntentRouting`, which forwards the shared payload as params.
 */
export default function Share() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const params = useLocalSearchParams<{ imageUri?: string; text?: string; webUrl?: string }>();

  const imageUri = firstParam(params.imageUri);
  const text = firstParam(params.text);
  const webUrl = firstParam(params.webUrl);
  const body = shareBodyText({ text, webUrl });

  const people = usePeople();
  const circles = useCircles();
  const [query, setQuery] = useState('');

  // Members per circle, so we can show counts and hide empty circles (messaging
  // an empty circle is a dead end — mirrors the Message-all gating on Circles).
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const person of people) map[person.circle] = (map[person.circle] ?? 0) + 1;
    return map;
  }, [people]);

  const filteredCircles = useMemo(() => {
    const withMembers = circles.filter((circle) => (counts[circle.key] ?? 0) > 0);
    const q = query.trim().toLowerCase();
    if (!q) return withMembers;
    return withMembers.filter((circle) => circle.label.toLowerCase().includes(q));
  }, [circles, counts, query]);

  // People matches surface only once the user is searching — the default view is
  // still the circle list. Match by name, case-insensitive, capped so the list
  // stays scannable.
  const matchedPeople = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return people
      .filter((person) => person.name.toLowerCase().includes(q))
      .slice(0, MAX_PEOPLE_RESULTS);
  }, [people, query]);

  const selectCircle = (key: string) => {
    // Swap this modal for Message-all so backing out of the composer returns to
    // the app (not this picker). Forward only the params we actually have.
    const next: Record<string, string> = { circle: key };
    if (body) next.body = body;
    if (imageUri) next.imageUri = imageUri;
    router.replace({ pathname: '/message-circle', params: next });
  };

  const selectPerson = (id: string) => {
    // Swap this modal for the single-recipient composer, carrying the shared
    // content the same way `selectCircle` hands it to Message-all.
    const next: Record<string, string> = { id };
    if (body) next.body = body;
    if (imageUri) next.imageUri = imageUri;
    router.replace({ pathname: '/message-person', params: next });
  };

  const isSearching = query.trim().length > 0;
  const hasResults = filteredCircles.length > 0 || matchedPeople.length > 0;

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Share to Dunbar</Eyebrow>
        <Display style={styles.headline}>
          Send to a <DisplayEm>circle</DisplayEm> or <DisplayEm>friend</DisplayEm>.
        </Display>

        {imageUri || body ? (
          <View style={styles.preview}>
            {imageUri ? <Image source={{ uri: imageUri }} style={styles.previewThumb} /> : null}
            {body ? (
              <Muted style={styles.previewText} numberOfLines={imageUri ? 3 : 4}>
                {body}
              </Muted>
            ) : (
              <Muted style={styles.previewText}>Photo ready to send</Muted>
            )}
          </View>
        ) : null}

        <View style={styles.search}>
          <Body style={styles.searchIcon}>⌕</Body>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search circles and people"
            placeholderTextColor={c.faintest}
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
              <Body style={styles.searchClear}>✕</Body>
            </Pressable>
          ) : null}
        </View>

        {hasResults ? (
          <>
            {filteredCircles.length > 0 ? (
              <View style={styles.section}>
                {matchedPeople.length > 0 ? (
                  <Eyebrow style={styles.sectionLabel}>Circles</Eyebrow>
                ) : null}
                <View style={styles.list}>
                  {filteredCircles.map((circle) => (
                    <Pressable
                      key={circle.key}
                      onPress={() => selectCircle(circle.key)}
                      accessibilityRole="button"
                      accessibilityLabel={`Share to ${circle.label}`}
                      style={styles.row}>
                      <View style={[styles.dot, { backgroundColor: circle.color }]} />
                      <Title style={styles.rowLabel} numberOfLines={1}>
                        {circle.label}
                      </Title>
                      <Muted style={styles.rowCount}>
                        {counts[circle.key]} {counts[circle.key] === 1 ? 'person' : 'people'}
                      </Muted>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}

            {matchedPeople.length > 0 ? (
              <View style={styles.section}>
                <Eyebrow style={styles.sectionLabel}>People</Eyebrow>
                <View style={styles.list}>
                  {matchedPeople.map((person) => (
                    <Pressable
                      key={person.id}
                      onPress={() => selectPerson(person.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Share to ${displayName(person.name)}`}
                      style={styles.row}>
                      <Avatar
                        id={person.id}
                        initials={person.initials}
                        photoUri={person.photoUri}
                        size={28}
                      />
                      <Title style={styles.rowLabel} numberOfLines={1}>
                        {displayName(person.name)}
                      </Title>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}
          </>
        ) : (
          <Muted style={styles.empty}>
            {isSearching ? 'No circles or people match your search.' : 'No circles with people yet.'}
          </Muted>
        )}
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
    headline: {
      marginTop: 4,
      marginBottom: Spacing.lg,
    },
    preview: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 12,
      marginBottom: Spacing.lg,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
    },
    previewThumb: {
      width: 44,
      height: 44,
      borderRadius: Radius.sm,
      backgroundColor: c.surface,
    },
    previewText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 18,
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
      fontSize: 22,
      lineHeight: 24,
      color: c.faint,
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
    section: {
      marginTop: Spacing.md,
    },
    sectionLabel: {
      marginBottom: 8,
      fontSize: 11,
    },
    list: {
      gap: 6,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 14,
      paddingHorizontal: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    dot: {
      width: 12,
      height: 12,
      borderRadius: Radius.pill,
    },
    rowLabel: {
      flex: 1,
      fontSize: 16,
    },
    rowCount: {
      fontSize: 13,
    },
    empty: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 14,
    },
  });
