import * as Location from 'expo-location';
import { type ReactElement, useCallback } from 'react';
import { Platform } from 'react-native';

import { getSettingSync, saveAddedLocation } from '@/data/repository';
import { useLocationPriming } from '@/hooks/use-location-priming';
import {
  ADD_FLOW_DECLINE_CAP,
  ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
  LOCATION_PRIMING_DECLINED_KEY,
  nextPrimingAction,
  parseDeclineCount,
  withTimeout,
} from '@/lib/added-location';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * Best-effort "remember where you added this contact" capture, plus its
 * pre-permission priming (soft-ask). Wire it into the MANUAL add-contact flow:
 * call {@link AddedLocationCapture.captureForNewContact} after the person is
 * created, and render {@link AddedLocationCapture.primingModal} in the tree.
 *
 * Flow (never blocks the add — the contact already exists before any of this):
 *   - permission already GRANTED → capture silently, no modal.
 *   - permission UNDETERMINED and not previously declined → show the priming
 *     modal FIRST; only "Allow location" triggers the real OS prompt; "Not now"
 *     counts a decline, which is all it takes to retire this flow's soft-ask.
 *   - permission DENIED / can't-ask-again, or a prior decline → skip silently
 *     (never fire a dead OS prompt, never re-nag).
 *
 * The sheet itself, the awaited decision and the decline write all belong to
 * `use-location-priming`, shared with the Where tab's explainer. What stays here is
 * the trigger and what to do with a yes: read the permission, decide, then capture.
 *
 * `captureForNewContact` resolves once the permission decision is made; the GPS
 * fix + row patch run fire-and-forget after, so a slow fix never gates the flow.
 * Web / unsupported platforms are a no-op.
 */
export type AddedLocationCapture = {
  /** Run the priming/permission/capture flow for a just-created manual contact. */
  captureForNewContact: (personId: string) => Promise<void>;
  /** The priming modal element to render once in the host screen's tree. */
  primingModal: ReactElement;
};

export function useAddedLocation(): AddedLocationCapture {
  const { requestPriming, primingModal } = useLocationPriming();

  const captureForNewContact = useCallback(
    async (personId: string): Promise<void> => {
      if (!isNative) return;

      const captureAndSave = async (): Promise<void> => {
        try {
          const pos = await withTimeout(
            Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
            ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
          );
          if (!pos) return;
          await saveAddedLocation(personId, pos.coords.latitude, pos.coords.longitude);
        } catch {
          // Best-effort: a location failure never surfaces — the contact stands.
        }
      };

      let permission;
      try {
        permission = await Location.getForegroundPermissionsAsync();
      } catch {
        return;
      }
      // Defensive: a build/platform where the module resolves nothing → skip rather
      // than throw. The contact is already created; capture is strictly best-effort.
      if (!permission) return;

      // ONE decline retires this flow's soft-ask, whichever surface collected it. The
      // shared count rises past that cap for the Where explainer's benefit; the add
      // flow deliberately does not follow it up there.
      const declined =
        parseDeclineCount(getSettingSync(LOCATION_PRIMING_DECLINED_KEY)) >= ADD_FLOW_DECLINE_CAP;
      const action = nextPrimingAction({
        permission: { status: permission.status, canAskAgain: permission.canAskAgain },
        declined,
      });

      if (action === 'skip') return;
      if (action === 'capture') {
        void captureAndSave();
        return;
      }

      // action === 'prime': show the soft-ask and wait for the user's choice. A
      // refusal is counted inside `useLocationPriming`, so there is nothing to
      // persist here — just stop.
      const allowed = await requestPriming();
      if (!allowed) return;

      try {
        const requested = await Location.requestForegroundPermissionsAsync();
        if (requested.status === 'granted') void captureAndSave();
      } catch {
        // OS prompt failed to resolve — skip silently; the contact still stands.
      }
    },
    [requestPriming],
  );

  return { captureForNewContact, primingModal };
}
