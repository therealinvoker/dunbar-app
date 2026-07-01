import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { resetCalendarSyncBanner, useCalendarSync } from '@/lib/calendar-sync';

/**
 * App-wide, non-blocking progress banner for the durable calendar import.
 * Stays visible across navigation; auto-dismisses a few seconds after finishing.
 */
export function ImportBanner() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { status, fraction, imported, unavailable, needsPermission } = useCalendarSync();
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- banner visibility syncs to external calendar-sync status transitions
    if (status === 'running') setHidden(false);
    if (status === 'done' || status === 'error') {
      const t = setTimeout(() => {
        setHidden(true);
        resetCalendarSyncBanner();
      }, 4000);
      return () => clearTimeout(t);
    }
  }, [status]);

  if (status === 'idle' || hidden) return null;

  const message =
    status === 'running'
      ? `Scanning your calendar… ${Math.round(fraction * 100)}%`
      : status === 'done'
        ? imported > 0
          ? `Imported ${imported.toLocaleString()} from your meetings`
          : 'No meeting contacts found'
        : unavailable
          ? 'Calendar not available on this device'
          : needsPermission
            ? 'Calendar permission needed'
            : 'Calendar sync paused';

  return (
    <View style={[styles.wrap, { top: insets.top + Spacing.xs }]} pointerEvents="box-none">
      <Pressable
        style={styles.banner}
        onPress={() => {
          if (status !== 'running') {
            setHidden(true);
            resetCalendarSyncBanner();
          }
        }}>
        {status === 'running' ? (
          <ActivityIndicator size="small" color={c.accentSoft} />
        ) : (
          <View style={styles.dot} />
        )}
        <Body style={styles.text} numberOfLines={1}>
          {message}
        </Body>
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
      zIndex: 50,
    },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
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
  });
