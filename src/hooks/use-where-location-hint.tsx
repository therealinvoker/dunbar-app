import * as Location from 'expo-location';
import { type ReactElement, useCallback, useEffect, useState } from 'react';
import { Linking, Platform } from 'react-native';

import { getSettingSync } from '@/data/repository';
import { useLocationPriming } from '@/hooks/use-location-priming';
import { useSurfaceVisible } from '@/hooks/use-surface-visible';
import {
  LOCATION_PRIMING_DECLINED_KEY,
  type LocationRowState,
  locationRowState,
  parseDeclineCount,
  type WhereLocationHint,
  whereLocationHint,
} from '@/lib/added-location';

/**
 * Whether the hint applies to this host, mirroring the gate `use-added-location` opens
 * with: the Mac never stamps a contact, so offering it the permission would buy the
 * user a browser geolocation prompt in exchange for nothing.
 */
const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

export type WhereLocationHintState = {
  /** What to render on the card, per {@link whereLocationHint}. `none` renders nothing. */
  hint: WhereLocationHint;
  /** What tapping the hint does — soft-ask in `prime`, iOS Settings in `settings`. */
  activate: () => void;
  /** The soft-ask element to render once in the screen's tree. */
  primingModal: ReactElement;
};

/**
 * The location explainer on the Where tab's empty searched-place card.
 *
 * It is offered THERE, and only there, because that card is the one moment the gap is
 * both visible and asked for: the user typed a place, Dunbar found it, and had nothing
 * to show. That also rate-limits it for free — most visits to Where involve no search
 * at all — which is why there is no separate throttle beyond the decline cap.
 *
 * The `prime` path goes through the soft-ask and NEVER calls
 * `requestForegroundPermissionsAsync` itself. An OS location dialog appearing because
 * someone searched a town is precisely the thing this hint was added to prevent, so the
 * real prompt is only reachable from inside the modal.
 *
 * FRESHNESS: the `settings` path leaves the app, and the user can grant while they are
 * away — so the permission is re-read on every return to this surface, the same
 * treatment and for the same reason as `useLocationSetting`. The decline count is read
 * on that pass too; a decline taken while mounted is folded in optimistically so the
 * cap can retire the hint without waiting for a tab switch.
 */
export function useWhereLocationHint(): WhereLocationHintState {
  const [state, setState] = useState<LocationRowState | null>(null);
  const [declineCount, setDeclineCount] = useState(0);
  const { requestPriming, primingModal } = useLocationPriming();
  const visible = useSurfaceVisible('where');

  useEffect(() => {
    if (!visible || !isNative) return;
    let cancelled = false;
    void (async () => {
      try {
        const permission = await Location.getForegroundPermissionsAsync();
        // Defensive for the same reason as the Settings row: a host where the module
        // resolves nothing shows no hint rather than asserting a state.
        if (!permission || cancelled) return;
        setState(
          locationRowState({ status: permission.status, canAskAgain: permission.canAskAgain }),
        );
        setDeclineCount(parseDeclineCount(getSettingSync(LOCATION_PRIMING_DECLINED_KEY)));
      } catch {
        // No usable location module — leave the hint as it was.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const hint = whereLocationHint({ state, declineCount });

  const activate = useCallback(() => {
    if (hint === 'none') return;
    if (hint === 'settings') {
      void Linking.openSettings();
      return;
    }
    void (async () => {
      const allowed = await requestPriming();
      if (!allowed) {
        // `useLocationPriming` already persisted the increment; mirror it here so the
        // cap counts this refusal against a hint that is still on screen.
        setDeclineCount((count) => count + 1);
        return;
      }
      const requested = await Location.requestForegroundPermissionsAsync().catch(() => null);
      // A dismissed-undecided prompt leaves the state alone; the next return re-reads.
      if (!requested) return;
      setState(locationRowState({ status: requested.status, canAskAgain: requested.canAskAgain }));
    })();
  }, [hint, requestPriming]);

  return { hint, activate, primingModal };
}
