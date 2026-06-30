import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import {
  CIRCLE_KEYS,
  CircleColors,
  type CircleKey,
  type Palette,
  Radius,
  RING_KEYS,
  Spacing,
} from '@/constants/theme';
import { setCircle, setSetting } from '@/data/repository';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';

/** Folders shown on the review screen — every group, Network (unsorted) last. */
const ORDER: readonly CircleKey[] = CIRCLE_KEYS;
/** A person can be filed into one of the four curated circles. */
const PICKER: readonly CircleKey[] = RING_KEYS;

export default function Review() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const people = usePeople();

  // Progressive disclosure: Inner is open by default; the rest start collapsed
  // but show their count so nothing feels hidden. Tap a header to expand.
  const [expanded, setExpanded] = useState<Record<CircleKey, boolean>>({
    inner: true,
    close: false,
    friends: false,
    acquaintances: false,
    network: false,
  });
  const toggle = (key: CircleKey) =>
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));

  const finish = async () => {
    await setSetting('onboarding_complete', '1');
    void syncDailyNudgeFromSettings();
    router.replace('/(tabs)/today');
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Eyebrow>Step two</Eyebrow>
        <Display style={styles.headline}>Review your circles.</Display>
        <Body style={styles.body}>
          We sorted everyone by how often you actually talk. Move anyone who feels off.
        </Body>
        <Muted style={styles.hint}>Tap a circle to expand · scroll to see everyone</Muted>

        {ORDER.map((key) => {
          const meta = CircleColors[key];
          const members = people.filter((p) => p.circle === key);
          if (members.length === 0) return null;
          const open = expanded[key];
          return (
            <View key={key} style={styles.group}>
              <Pressable
                onPress={() => toggle(key)}
                style={styles.groupHeader}
                hitSlop={8}>
                <View style={[styles.dot, { backgroundColor: meta.color }]} />
                <Title style={styles.groupName}>{meta.label}</Title>
                <Muted style={styles.groupCount}>{members.length}</Muted>
                <Text style={styles.chevron}>{open ? '▾' : '▸'}</Text>
              </Pressable>

              {open
                ? members.map((p) => (
                    <Card key={p.id} style={styles.personCard}>
                      <View style={styles.personHeader}>
                        <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={42} />
                        <View style={styles.personText}>
                          <Title style={styles.personName}>{p.name}</Title>
                          <Muted style={styles.personMeta}>{p.channelLabel}</Muted>
                        </View>
                      </View>

                      <View style={styles.selectorRow}>
                        <Text style={styles.selectorLabel}>CIRCLE</Text>
                        <View style={styles.selector}>
                          {PICKER.map((opt) => {
                            const active = p.circle === opt;
                            return (
                              <Pressable
                                key={opt}
                                onPress={() => setCircle(p.id, opt)}
                                style={[
                                  styles.segment,
                                  active && { backgroundColor: CircleColors[opt].color },
                                ]}>
                                <Text
                                  numberOfLines={1}
                                  style={[styles.segmentText, active && styles.segmentTextActive]}>
                                  {CircleColors[opt].shortLabel}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    </Card>
                  ))
                : null}
            </View>
          );
        })}

        {/* Clears the pinned footer so the last card isn't hidden behind it. */}
        <View style={styles.footerSpacer} />
      </Screen>

      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.md }]}>
        <Button label="Looks right — continue" onPress={finish} />
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: Spacing.sm,
    },
    headline: {
      marginTop: Spacing.xs,
    },
    body: {
      marginBottom: 2,
    },
    hint: {
      fontSize: 12.5,
      color: c.faint,
      marginBottom: Spacing.sm,
    },
    group: {
      gap: 10,
      marginTop: Spacing.md,
    },
    groupHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 4,
    },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    groupName: {
      flex: 1,
      fontSize: 13,
    },
    groupCount: {
      color: c.faint,
      fontWeight: '600',
    },
    chevron: {
      color: c.faintest,
      fontSize: 13,
      width: 16,
      textAlign: 'center',
    },
    personCard: {
      gap: 12,
    },
    personHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    personText: {
      flex: 1,
      gap: 2,
    },
    personName: {
      fontSize: 15,
    },
    personMeta: {
      fontSize: 12,
    },
    selectorRow: {
      gap: 7,
    },
    selectorLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.6,
      color: c.faintest,
    },
    selector: {
      flexDirection: 'row',
      gap: 6,
    },
    segment: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 7,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    segmentText: {
      fontSize: 10.5,
      fontWeight: '600',
      color: c.muted,
    },
    segmentTextActive: {
      color: c.white,
    },
    footerSpacer: {
      height: 72,
    },
    footer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.md,
      backgroundColor: c.bg,
      borderTopWidth: 1,
      borderTopColor: c.border,
      shadowColor: '#000',
      shadowOpacity: 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: -3 },
    },
  });
