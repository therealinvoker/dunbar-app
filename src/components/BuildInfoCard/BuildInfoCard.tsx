import * as Clipboard from 'expo-clipboard';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/Card';
import { Muted } from '@/components/Text';
import { lightCardLift, type Palette } from '@/constants/theme';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  channelLabel,
  createdAtLabel,
  readBuildInfo,
  runtimeLabel,
  sourceLabel,
  updateIdLabel,
} from '@/lib/update-info';

/**
 * One label/value pair. Values render selectable so IDs can be copied by hand
 * even without the long-press action, and long values (UUID-shaped update IDs)
 * stack under their label rather than being clipped on the right.
 */
function InfoRow({
  label,
  value,
  first,
  mono,
}: {
  label: string;
  value: string;
  first?: boolean;
  mono?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.row, !first && styles.divider]}>
      <Muted style={styles.label}>{label}</Muted>
      <Text selectable style={[styles.value, mono && styles.mono]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * An always-visible build / OTA diagnostics block for Settings. It reads the
 * running Expo update from `expo-updates` (defensively — see `readBuildInfo`) and
 * shows the update ID, channel, runtime, publish time, source and native app
 * version so the exact bundle a device is running can be confirmed at a glance
 * and cross-referenced against the EAS dashboard.
 *
 * The Update ID is the value people need to copy for that cross-check, so its row
 * is long-press-to-copy via `expo-clipboard` (already a dependency) when an OTA
 * update is applied; the embedded fallback has nothing to copy.
 */
export function BuildInfoCard() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const info = readBuildInfo();

  const canCopyUpdateId = info.updateId != null;
  const copyUpdateId = () => {
    if (!info.updateId) return;
    // Fire-and-forget: a clipboard failure must never crash Settings, and the
    // toast is optimistic in the overwhelmingly common success case.
    void Clipboard.setStringAsync(info.updateId).catch(() => {});
    showSuccessToast('Update ID copied');
  };

  return (
    <Card padded={false} style={[styles.group, !isDark && styles.cardLight]}>
      <Pressable
        onLongPress={canCopyUpdateId ? copyUpdateId : undefined}
        disabled={!canCopyUpdateId}
        accessibilityRole={canCopyUpdateId ? 'button' : undefined}
        accessibilityLabel={
          canCopyUpdateId ? 'Update ID — long press to copy' : undefined
        }
        accessibilityHint={
          canCopyUpdateId ? 'Copies the running update ID to your clipboard' : undefined
        }
        style={[styles.row]}>
        <Muted style={styles.label}>Update ID</Muted>
        <Text selectable style={[styles.value, styles.mono]}>
          {updateIdLabel(info)}
        </Text>
      </Pressable>
      <InfoRow label="Source" value={sourceLabel(info)} />
      <InfoRow label="Channel" value={channelLabel(info)} />
      <InfoRow label="Runtime version" value={runtimeLabel(info)} mono />
      <InfoRow label="Update created" value={createdAtLabel(info)} />
      <InfoRow label="App version" value={info.appVersion} />
      {info.emergencyLaunchReason ? (
        <InfoRow label="Rolled back" value={info.emergencyLaunchReason} />
      ) : null}
    </Card>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    group: {
      overflow: 'hidden',
    },
    // Light-only lift so the block separates from the Settings background,
    // matching every other grouped section on the screen.
    cardLight: lightCardLift(c),
    row: {
      paddingHorizontal: 15,
      paddingVertical: 12,
      gap: 3,
    },
    divider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    label: {
      fontSize: 12,
    },
    value: {
      fontSize: 14,
      color: c.ink,
    },
    mono: {
      fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
      fontSize: 13,
    },
  });
