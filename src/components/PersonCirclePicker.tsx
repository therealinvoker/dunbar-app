import { useState } from 'react';
import { Platform } from 'react-native';

import { CirclePicker, sharedCircleDisplayName } from '@/components/CirclePicker';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import type { CircleKey } from '@/constants/theme';
import type { PersonSharedCircleLink } from '@/hooks/use-person-shared-circles';

/**
 * PURE: whether the circle picker should be on screen.
 *
 * Toggling a shared pool no longer dismisses the picker, so `pickerOpen` stays true straight
 * through the "Stop sharing?" confirmation — cancelling it lands the user back where they were
 * instead of forcing a reopen. On iOS two sibling `<Modal>`s can't present at once, so there the
 * picker yields the screen while the confirmation is up and comes straight back when it resolves,
 * either way. Web renders both as plain overlays and has no such limit, so the picker just stays
 * put underneath.
 */
export function circlePickerVisible(
  pickerOpen: boolean,
  confirmOpen: boolean,
  isNative: boolean,
): boolean {
  if (!pickerOpen) return false;
  return !(isNative && confirmOpen);
}

/**
 * PURE: the body of the "Stop sharing?" confirmation.
 *
 * Withdrawing is the one shared-circle action that reaches other people's devices, so the copy has
 * to name the pool being left AND promise the two things users fear (see `77a87b9`): the friend
 * keeps their personal circle, and their card is untouched.
 */
export function unshareConfirmMessage(
  who: string,
  circleName: string | undefined,
  circleLabel: string,
): string {
  return `They'll be removed from the ${sharedCircleDisplayName(circleName)} shared circle for everyone in it. ${who} stays in your ${circleLabel} circle and nothing on their card changes.`;
}

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name: string;
  current?: CircleKey;
  /** the person's PERSONAL circle, named in the confirmation as the thing withdrawing won't touch */
  currentLabel: string;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
  sharedCircles?: readonly PersonSharedCircleLink[];
  /** the raw contribute/withdraw path — this component decides when to actually call it */
  onToggleShared?: (sharedCircleId: string, next: boolean) => void;
};

/**
 * {@link CirclePicker} plus the one behaviour every caller that offers shared circles needs:
 * contributing is instant, but WITHDRAWING pulls the friend off every other member's list, so it
 * goes through the same confirmation the destructive "Remove from Dunbar" action uses.
 *
 * It lives here rather than in each screen so a surface can't ship the picker's shared section
 * without the guard — which is exactly how Today ended up offering no shared circles at all while
 * the person card offered them with a confirmation.
 */
export function PersonCirclePicker({
  visible,
  name,
  current,
  currentLabel,
  onSelect,
  onCancel,
  sharedCircles,
  onToggleShared,
}: Props) {
  // The shared circle whose pooled contribution is pending a "stop sharing" confirmation. Held as
  // a sibling of the picker (not nested inside it) because a Modal-in-Modal doesn't present
  // reliably on iOS: the picker steps aside first, then this dialog takes over.
  const [pendingUnshare, setPendingUnshare] = useState<PersonSharedCircleLink | null>(null);

  // Neither direction closes the picker. Shared membership is a multi-select toggle — a friend can
  // be in several pools — so dismissing after every tap forced a reopen per pool.
  const handleToggleShared = (sharedCircleId: string, next: boolean) => {
    if (next) {
      onToggleShared?.(sharedCircleId, true);
      return;
    }
    const link = sharedCircles?.find((l) => l.sharedCircleId === sharedCircleId);
    if (!link) return;
    setPendingUnshare(link);
  };

  // Confirmed: withdraw ONLY the pooled contribution. The friend's personal circle is untouched,
  // mirroring the copy-not-move semantics of contributing them.
  const confirmUnshare = () => {
    const link = pendingUnshare;
    setPendingUnshare(null);
    if (link) onToggleShared?.(link.sharedCircleId, false);
  };

  return (
    <>
      <CirclePicker
        visible={circlePickerVisible(visible, pendingUnshare != null, Platform.OS !== 'web')}
        name={name}
        current={current}
        onSelect={onSelect}
        onCancel={onCancel}
        sharedCircles={sharedCircles}
        onToggleShared={onToggleShared ? handleToggleShared : undefined}
      />

      <ConfirmDialog
        visible={pendingUnshare != null}
        title={`Stop sharing ${name}?`}
        message={unshareConfirmMessage(name, pendingUnshare?.name, currentLabel)}
        confirmLabel="Stop sharing"
        destructive
        onCancel={() => setPendingUnshare(null)}
        onConfirm={confirmUnshare}
      />
    </>
  );
}
