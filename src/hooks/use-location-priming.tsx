import { type ReactElement, useCallback, useRef, useState } from 'react';

import { LocationPrimingModal } from '@/components/LocationPrimingModal';
import { getSettingSync, setSetting } from '@/data/repository';
import { LOCATION_PRIMING_DECLINED_KEY, parseDeclineCount } from '@/lib/added-location';

/**
 * The location soft-ask, owned in ONE place.
 *
 * Two callers need it — the manual add-contact flow (`use-added-location`) and the
 * Where tab's empty-place explainer (`use-where-location-hint`) — and they differ
 * only in what makes them offer it and what they do once it is accepted. What they
 * MUST NOT differ in is the sheet itself, the shape of the decision, or the fact that
 * a refusal is recorded: a second copy of any of those is how one path quietly starts
 * firing a bare OS prompt, or stops counting refusals, without the other noticing.
 *
 * So this hook holds all three, and nothing else. It does not read the permission,
 * decide whether to prime, or call `requestForegroundPermissionsAsync` — the caller
 * knows its own trigger, and only the caller can act on a yes.
 */
export type LocationPriming = {
  /**
   * Show the soft-ask; resolves true on "Allow location", false on "Not now" or
   * Android hardware-back. A false ALSO increments the persisted decline count
   * before resolving, so no caller can forget to record one.
   */
  requestPriming: () => Promise<boolean>;
  /** The soft-ask element to render once in the host screen's tree. */
  primingModal: ReactElement;
};

export function useLocationPriming(): LocationPriming {
  const [visible, setVisible] = useState(false);
  // Resolver for the promise `requestPriming` hands back while the soft-ask is on
  // screen — settled true (Allow) / false (Not now) by the modal's buttons.
  const decisionResolver = useRef<((allowed: boolean) => void) | null>(null);

  const settleDecision = useCallback((allowed: boolean): void => {
    setVisible(false);
    const resolve = decisionResolver.current;
    decisionResolver.current = null;
    if (!allowed) {
      // Read-modify-write rather than a counter in state: the count outlives this
      // hook's mount (a decline in the add flow has to bind the Where hint too), and
      // the stored row is the only thing both consumers share. Safe against itself
      // because a decline closes the sheet, so a second one can't be issued until
      // the user takes another action.
      void setSetting(
        LOCATION_PRIMING_DECLINED_KEY,
        String(parseDeclineCount(getSettingSync(LOCATION_PRIMING_DECLINED_KEY)) + 1),
      );
    }
    resolve?.(allowed);
  }, []);

  const handleAllow = useCallback(() => settleDecision(true), [settleDecision]);
  const handleDismiss = useCallback(() => settleDecision(false), [settleDecision]);

  const requestPriming = useCallback(
    (): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        decisionResolver.current = resolve;
        setVisible(true);
      }),
    [],
  );

  const primingModal = (
    <LocationPrimingModal visible={visible} onAllow={handleAllow} onDismiss={handleDismiss} />
  );

  return { requestPriming, primingModal };
}
