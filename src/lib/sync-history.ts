/**
 * Records a completed device-to-device sync into the `import_events` history, so "Sync devices"
 * shows up in Settings ▸ Import history alongside Contacts / Calendar / Spreadsheet imports. A sync
 * brings data in exactly like an import does, so it belongs in the same log.
 *
 * WHERE THIS IS CALLED FROM, and why it matters:
 *
 * A sync is bidirectional — the MERGER computes the union and applies it, then the PEER is told to
 * converge and applies the very same union to itself (`convergeFromMerger`). Both legs run
 * `applyDeviceSync`, so recording inside the merge or the apply would log the one sync TWICE (once
 * per device, and on the merger's own screen twice over if a resolution re-merged). Instead this is
 * called from exactly one place: `closeLoop` in `src/app/import.tsx`, which runs once per
 * user-initiated sync, after the union has been applied, on the device the user started from. The
 * merge itself (`db-merge.ts`) stays pure and knows nothing about history.
 *
 * That also means the row is LOCAL: `import_events` is not part of the sync `DbSnapshot`, so history
 * never crosses devices and a later sync can neither duplicate nor overwrite it. Each device keeps
 * its own record of the syncs it initiated.
 */

import { Platform } from 'react-native';

import { recordDeviceSyncEvent } from '@/data/repository';
import { type CountableSnapshot, syncDelta } from '@/lib/import-history';

/**
 * Which device this one just combined with, derived from the platform we're running on rather than
 * from new plumbing: the desktop app view (web) can only have synced with the phone, and the phone
 * (native) scans the desktop's QR, so it can only have synced with the Mac. Good enough to make the
 * history row specific ("Synced with your Mac") without threading a device name through the wire.
 */
export function deviceSyncPeerLabel(): string {
  return Platform.OS === 'web' ? 'your phone' : 'your Mac';
}

/**
 * Log one completed sync, given the pre-merge local snapshot and the merged union that was applied.
 * The counts are stored as DELTAS (`after - before`), matching the desktop toast, because what the
 * user needs confirmed is what this sync changed — not how big their database now is.
 *
 * Best-effort by contract: the sync has ALREADY succeeded and been committed by the time we get
 * here, so a history write must never surface an error or undo anything. Everything is contained,
 * and the function never rejects.
 */
export async function recordDeviceSync(
  before: CountableSnapshot | null | undefined,
  after: CountableSnapshot | null | undefined,
  peerLabel: string = deviceSyncPeerLabel(),
): Promise<void> {
  try {
    const delta = syncDelta(before, after);
    await recordDeviceSyncEvent({
      peopleAdded: delta.people,
      circlesAdded: delta.circles,
      touchpointsAdded: delta.touchpoints,
      peerLabel,
    });
  } catch {
    // Logging is not the sync. A failure here leaves the (already-committed) merge untouched.
  }
}
