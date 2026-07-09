import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { resetCalendarSyncBanner, useCalendarSync } from '@/lib/calendar-sync';
import { resetContactsImportBanner, useContactsImport } from '@/lib/scoring';

type BannerSource = 'calendar' | 'contacts';

/**
 * App-wide, non-blocking progress banner for calendar + contacts sync.
 * Stays visible across navigation; auto-dismisses a few seconds after finishing.
 *
 * Priority when both could show:
 *   1. Prefer whichever is currently `running` (calendar wins if both running —
 *      calendar steps are shorter slices; contacts keep going in the background).
 *   2. Else prefer the most recent non-idle terminal state (done/error).
 *   3. Else hide.
 */
export function ImportBanner() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const cal = useCalendarSync();
  const contacts = useContactsImport();
  const [hidden, setHidden] = useState(false);
  const [dismissedSource, setDismissedSource] = useState<BannerSource | null>(null);

  const source: BannerSource | null = (() => {
    if (cal.status === 'running') return 'calendar';
    if (contacts.status === 'running') return 'contacts';
    if (cal.status === 'done' || cal.status === 'error') return 'calendar';
    if (contacts.status === 'done' || contacts.status === 'error') return 'contacts';
    return null;
  })();

  const active =
    source === 'calendar'
      ? cal
      : source === 'contacts'
        ? contacts
        : null;
  const status = active?.status ?? 'idle';

  useEffect(() => {
    if (status === 'running') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- banner visibility syncs to external sync status transitions
      setHidden(false);
      setDismissedSource(null);
    }
    if (status === 'done' || status === 'error') {
      const t = setTimeout(() => {
        setHidden(true);
        if (source === 'calendar') resetCalendarSyncBanner();
        else if (source === 'contacts') resetContactsImportBanner();
      }, 4000);
      return () => clearTimeout(t);
    }
  }, [status, source]);

  if (!source || !active || status === 'idle' || hidden || dismissedSource === source) {
    return null;
  }

  const pct = Math.round(active.fraction * 100);
  const message =
    source === 'calendar'
      ? status === 'running'
        ? `Scanning your calendar… ${pct}%`
        : status === 'done'
          ? active.imported > 0
            ? `Imported ${active.imported.toLocaleString()} from your meetings`
            : 'No meeting contacts found'
          : active.unavailable
            ? 'Calendar not available on this device'
            : active.needsPermission
              ? 'Calendar permission needed'
              : 'Calendar sync paused'
      : status === 'running'
        ? `Syncing contacts… ${pct}% — you can keep using the app`
        : status === 'done'
          ? active.imported > 0
            ? `Imported ${active.imported.toLocaleString()} contacts`
            : 'Contacts updated'
          : active.unavailable
            ? 'Contacts not available on this device'
            : active.needsPermission
              ? 'Contacts permission needed'
              : 'Contacts sync paused';

  const dismiss = () => {
    if (status === 'running') return;
    setHidden(true);
    setDismissedSource(source);
    if (source === 'calendar') resetCalendarSyncBanner();
    else resetContactsImportBanner();
  };

  return (
    <View style={[styles.wrap, { top: insets.top + Spacing.xs }]} pointerEvents="box-none">
      <Pressable style={styles.banner} onPress={dismiss}>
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
