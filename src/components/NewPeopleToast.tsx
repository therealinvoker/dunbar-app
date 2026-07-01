import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { clearNewPeopleNotice, useNewPeopleNotice } from '@/lib/scoring';

const VISIBLE_MS = 7000;

/**
 * App-wide tappable toast shown when a background sync discovers new people.
 * Tapping opens the New people triage view; auto-dismisses after a few seconds.
 */
export function NewPeopleToast() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const notice = useNewPeopleNotice();
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!notice) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reveal toast in response to an external new-people notice
    setHidden(false);
    const t = setTimeout(() => setHidden(true), VISIBLE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  if (!notice || hidden) return null;

  const n = notice.count;
  const open = () => {
    clearNewPeopleNotice();
    router.push('/new-friends');
  };

  return (
    <View
      style={[styles.wrap, { bottom: insets.bottom + 104 }]}
      pointerEvents="box-none">
      <Pressable style={styles.toast} onPress={open}>
        <View style={styles.dot} />
        <Body style={styles.text} numberOfLines={1}>
          {n} new {n === 1 ? 'person' : 'people'} found · tap to sort
        </Body>
        <Body style={styles.action}>Review</Body>
      </Pressable>
      <Pressable hitSlop={10} onPress={() => clearNewPeopleNotice()} style={styles.dismiss}>
        <Body style={[styles.dismissText, { color: c.bg }]}>✕</Body>
      </Pressable>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      zIndex: 50,
    },
    toast: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
      backgroundColor: c.accentSoft,
    },
    text: {
      flex: 1,
      color: c.bg,
      fontSize: 13,
      fontWeight: '600',
    },
    action: {
      color: c.accentSoft,
      fontSize: 13.5,
      fontWeight: '700',
    },
    dismiss: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.ink,
    },
    dismissText: {
      fontSize: 13,
      fontWeight: '700',
    },
  });
