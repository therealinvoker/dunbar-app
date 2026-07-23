import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { CircleConflictResolver } from '@/components/CircleConflictResolver';
import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { applyDeviceSync } from '@/lib/db-handoff';
import {
  type CircleConflict,
  type CircleResolution,
  type DbSnapshot,
  type MergeStats,
  mergeDatabases,
} from '@/lib/db-merge';
import { parseSnapshotPayload, readLocalSnapshot } from '@/lib/sync-devices';

/**
 * DESKTOP-AS-PULLER bridge (web-only; a no-op on native). Lets the Electron shell run the SAME
 * non-destructive union — with the SAME {@link CircleConflictResolver} — inside the app view when the
 * MAC initiates a "Sync devices". The shell's main process pulls the phone's `/sync-snapshot.json`
 * over Node (the webview can't CORS-fetch the phone) and hands the JSON to `window.__dunbarSyncDevices`,
 * awaiting the returned promise (mirroring the `__dunbarImportCsv` bridge). We union it with THIS Mac's
 * DB, resolve any circle conflicts in an overlay, apply the union, and resolve the promise with stats —
 * at which point the shell serves the union and asks the phone to converge, so both devices end equal.
 */
type Pending = {
  conflicts: CircleConflict[];
  local: DbSnapshot;
  remote: DbSnapshot;
  resolve: (stats: MergeStats) => void;
};

type SyncBridge = (remoteJson: string) => Promise<MergeStats>;

export function DesktopSyncBridge() {
  const styles = useThemedStyles(makeStyles);
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as { __dunbarSyncDevices?: SyncBridge };
    const bridge: SyncBridge = (remoteJson: string) =>
      new Promise<MergeStats>((resolve, reject) => {
        try {
          const remote = parseSnapshotPayload(remoteJson);
          const local = readLocalSnapshot();
          const result = mergeDatabases(local, remote);
          if (result.conflicts.length === 0) {
            const applied = applyDeviceSync(local, remote);
            resolve(applied.stats);
          } else {
            setPending({ conflicts: result.conflicts, local, remote, resolve });
          }
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Sync failed'));
        }
      });
    w.__dunbarSyncDevices = bridge;
    return () => {
      delete w.__dunbarSyncDevices;
    };
  }, []);

  // Only ever called from the resolver rendered below, which is recreated each render closing over the
  // current `pending` — so reading it from state (no ref) is always the live value.
  const finish = (resolution?: CircleResolution) => {
    if (!pending) return;
    const { local, remote, resolve } = pending;
    setPending(null);
    const applied = applyDeviceSync(local, remote, resolution);
    resolve(applied.stats);
  };

  if (Platform.OS !== 'web' || !pending) return null;

  // Full-screen overlay so the resolver sits above the app view; web-only, so no native chrome needed.
  return (
    <View style={styles.overlay} pointerEvents="auto">
      <View style={styles.sheet}>
        <CircleConflictResolver
          conflicts={pending.conflicts}
          onResolve={(resolution) => finish(resolution)}
          onCancel={() => finish(undefined)}
        />
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    overlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.5)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.lg,
      zIndex: 1000,
    },
    sheet: {
      width: '100%',
      maxWidth: 560,
      maxHeight: '90%',
      borderRadius: 16,
      backgroundColor: c.bg,
      overflow: 'hidden',
      padding: Spacing.md,
    },
  });
