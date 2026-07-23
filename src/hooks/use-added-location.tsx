import * as Location from 'expo-location';
import { type ReactElement, useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { LocationPrimingModal } from '@/components/LocationPrimingModal';
import { getSettingSync, saveAddedLocation, setSetting } from '@/data/repository';
import {
  ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
  LOCATION_PRIMING_DECLINED_KEY,
  nextPrimingAction,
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
 *     persists a decline so we never nag again.
 *   - permission DENIED / can't-ask-again, or a prior decline → skip silently
 *     (never fire a dead OS prompt, never re-nag).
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
  const [primingVisible, setPrimingVisible] = useState(false);
  // Resolver for the promise `captureForNewContact` awaits while the soft-ask is
  // on screen — settled true (Allow) / false (Not now) by the modal's buttons.
  const decisionResolver = useRef<((allowed: boolean) => void) | null>(null);

  const settleDecision = useCallback((allowed: boolean): void => {
    setPrimingVisible(false);
    const resolve = decisionResolver.current;
    decisionResolver.current = null;
    resolve?.(allowed);
  }, []);

  const handleAllow = useCallback(() => settleDecision(true), [settleDecision]);
  const handleDismiss = useCallback(() => settleDecision(false), [settleDecision]);

  const captureForNewContact = useCallback(async (personId: string): Promise<void> => {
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

    const declined = getSettingSync(LOCATION_PRIMING_DECLINED_KEY) === '1';
    const action = nextPrimingAction({
      permission: { status: permission.status, canAskAgain: permission.canAskAgain },
      declined,
    });

    if (action === 'skip') return;
    if (action === 'capture') {
      void captureAndSave();
      return;
    }

    // action === 'prime': show the soft-ask and wait for the user's choice.
    const allowed = await new Promise<boolean>((resolve) => {
      decisionResolver.current = resolve;
      setPrimingVisible(true);
    });
    if (!allowed) {
      // Explicit decline → remember it so we never auto-prime again.
      void setSetting(LOCATION_PRIMING_DECLINED_KEY, '1');
      return;
    }

    try {
      const requested = await Location.requestForegroundPermissionsAsync();
      if (requested.status === 'granted') void captureAndSave();
    } catch {
      // OS prompt failed to resolve — skip silently; the contact still stands.
    }
  }, []);

  const primingModal = (
    <LocationPrimingModal
      visible={primingVisible}
      onAllow={handleAllow}
      onDismiss={handleDismiss}
    />
  );

  return { captureForNewContact, primingModal };
}
