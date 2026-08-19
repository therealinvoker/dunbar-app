import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useReviewPrompt } from '@/hooks/use-review-prompt';

/** Deliberately says the App Store out loud — see {@link REVIEW_PROMPT_MESSAGE}. */
export const REVIEW_PROMPT_TITLE = 'Enjoying Dunbar?';

/**
 * The copy has one job beyond being pleasant: warn the user they're about to LEAVE. The App Store
 * ejection is the honest cost of shipping this without a native build, and a "Rate Dunbar" button
 * that silently throws someone out of the app is exactly the surprise this dialog exists to prevent.
 */
export const REVIEW_PROMPT_MESSAGE =
  "A quick rating helps other people find it. We'll open the App Store so you can leave one.";

export const REVIEW_PROMPT_CONFIRM = 'Rate Dunbar';
export const REVIEW_PROMPT_CANCEL = 'Not now';

/**
 * Root-mounted host for the App Store review ask. Inert until `@/lib/store-review` decides a success
 * moment is worth spending an ask on, which is at most once a session and — with the cooldown and the
 * yearly cap — rarely that.
 *
 * Both buttons settle the awaiting policy code: yes opens the store, no starts the cooldown. See
 * `deliverAsk` for why declining costs an ask on purpose.
 */
export function ReviewPrompt() {
  const prompt = useReviewPrompt();

  return (
    <ConfirmDialog
      visible={!!prompt}
      title={REVIEW_PROMPT_TITLE}
      message={REVIEW_PROMPT_MESSAGE}
      confirmLabel={REVIEW_PROMPT_CONFIRM}
      cancelLabel={REVIEW_PROMPT_CANCEL}
      onConfirm={() => prompt?.resolve(true)}
      onCancel={() => prompt?.resolve(false)}
    />
  );
}
