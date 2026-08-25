import * as Location from 'expo-location';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform } from 'react-native';

import { setSetting } from '@/data/repository';
import { useSurfaceVisible } from '@/hooks/use-surface-visible';
import {
  LOCATION_PRIMING_DECLINED_KEY,
  type LocationRowState,
  locationRowState,
} from '@/lib/added-location';

/**
 * Whether the Settings location row applies to this host. Mirrors the `isNative` gate
 * `use-added-location` opens with: the capture only ever runs on the phone, so the Mac
 * has nothing to control and must not be offered the row at all.
 */
export const LOCATION_ROW_SUPPORTED = Platform.OS === 'ios' || Platform.OS === 'android';

export type LocationSetting = {
  /** `null` until the first permission read lands (or if the module can't answer). */
  state: LocationRowState | null;
  /**
   * What tapping the row does, per state — see {@link useLocationSetting}. Named for
   * activation rather than toggling because two of the three states don't toggle
   * anything: they hand the decision to iOS.
   */
  activate: () => void;
};

/**
 * Live state + behaviour for Settings ▸ Privacy ▸ Location.
 *
 * The OS grant is the ONLY source of truth. There is deliberately no local "capture
 * enabled" flag beside it: a second switch could disagree with iOS, and then neither
 * screen would be telling the truth. So the row reads
 * `getForegroundPermissionsAsync` (which never spends the prompt) and acts three ways,
 * per {@link locationRowState}:
 *
 *   - `granted` / `blocked` → `Linking.openSettings()`. Nothing in-app can grant or
 *     revoke a permission, and for `blocked` the system prompt is already spent.
 *   - `ask` → clear the soft-ask decline and fire the REAL prompt right away. The
 *     user just asked for this; making them go add a contact to find out whether it
 *     worked would be a pointless delay. The result lands straight back in `state`,
 *     so the row shows granted or denied without a round trip.
 *
 * FRESHNESS: two of the three actions leave the app, and the user can change the
 * permission while they are away. Re-reading on every return to this surface (the
 * shared `useSurfaceVisible` singletons, rather than a private `AppState`
 * subscription) is what stops the row showing a decision iOS has already overruled.
 */
export function useLocationSetting(): LocationSetting {
  const [state, setState] = useState<LocationRowState | null>(null);
  const visible = useSurfaceVisible('settings');

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      try {
        const permission = await Location.getForegroundPermissionsAsync();
        // Defensive for the same reason as the capture flow: a host where the module
        // resolves nothing leaves the row hidden rather than asserting a state.
        if (!permission || cancelled) return;
        setState(
          locationRowState({ status: permission.status, canAskAgain: permission.canAskAgain }),
        );
      } catch {
        // No usable location module — leave the row as it was.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const activate = useCallback(() => {
    if (state === null) return;
    if (state !== 'ask') {
      void Linking.openSettings();
      return;
    }
    void (async () => {
      // Reset the decline COUNT first, so the add flow and the Where explainer both
      // prime again even if the user dismisses the system dialog without deciding.
      // Turning the row on is the most explicit "yes" the user can give; it would be
      // perverse to leave a tally of old refusals still suppressing the offer.
      //
      // Written as '0' rather than DELETED. Every reader runs it through
      // `parseDeclineCount`, which answers 0 for '0' and for absent alike — but the two
      // are not the same to the merge. Deleting the row restores the ABSENCE that
      // `SETTINGS_DEFAULTS` seeds this key to eliminate, and absent is the one case
      // `unionByKey` fills from the peer, so a Mac on a build that predates the
      // device-local filter could re-seed a decline at the next merge. See the seeding
      // note in `data/device-local-settings.ts`.
      await setSetting(LOCATION_PRIMING_DECLINED_KEY, '0');
      try {
        const requested = await Location.requestForegroundPermissionsAsync();
        if (!requested) return;
        setState(
          locationRowState({ status: requested.status, canAskAgain: requested.canAskAgain }),
        );
      } catch {
        // The prompt never resolved — the next return to this surface re-reads.
      }
    })();
  }, [state]);

  return { state, activate };
}
