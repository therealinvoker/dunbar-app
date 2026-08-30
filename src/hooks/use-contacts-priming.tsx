import { type ReactElement, useCallback, useRef, useState } from 'react';

import { ContactsPrimingModal } from '@/components/ContactsPrimingModal';

/**
 * The Contacts soft-ask, owned in ONE place.
 *
 * Mirrors {@link useLocationPriming}: the hook holds the sheet, the shape of the
 * decision, and nothing else. It does NOT read the permission or call
 * `Contacts.requestPermissionsAsync` — the caller (the Connect-sources screen) knows
 * its own trigger (a tap on the Contacts "Sync" pill while permission is still
 * undetermined) and is the only thing that can act on a yes by kicking off the real
 * import, which is what actually spends the one-shot OS prompt.
 *
 * Unlike the location soft-ask there is no persisted decline count: this hook has a
 * single consumer and the trigger is an explicit Sync tap, so "Not now" simply skips
 * this attempt and the next tap offers again — nothing to bind across screens.
 */
export type ContactsPriming = {
  /**
   * Show the soft-ask; resolves true on "Allow contacts", false on "Not now" or
   * Android hardware-back. Resolving false leaves the OS prompt unspent so a later
   * Sync tap can offer it again.
   */
  requestPriming: () => Promise<boolean>;
  /** The soft-ask element to render once in the host screen's tree. */
  primingModal: ReactElement;
};

export function useContactsPriming(): ContactsPriming {
  const [visible, setVisible] = useState(false);
  // Resolver for the promise `requestPriming` hands back while the soft-ask is on
  // screen — settled true (Allow) / false (Not now) by the modal's buttons.
  const decisionResolver = useRef<((allowed: boolean) => void) | null>(null);

  const settleDecision = useCallback((allowed: boolean): void => {
    setVisible(false);
    const resolve = decisionResolver.current;
    decisionResolver.current = null;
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
    <ContactsPrimingModal visible={visible} onAllow={handleAllow} onDismiss={handleDismiss} />
  );

  return { requestPriming, primingModal };
}
