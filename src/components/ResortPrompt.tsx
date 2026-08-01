import { ConfirmDialog } from '@/components/ConfirmDialog';
import { clearResortPrompt, useResortPrompt } from '@/hooks/use-resort-prompt';

/**
 * Root-mounted host for the "Re-sort your circles?" confirmation. Renders the
 * app's themed {@link ConfirmDialog} with Yes/No buttons (instead of the
 * browser's un-relabelable Cancel/OK `window.confirm`) whenever an import path
 * requests a re-sort on web. Inert until {@link requestResortPrompt} fires, so it
 * is a harmless no-op on native (which keeps using the native Alert).
 */
export function ResortPrompt() {
  const prompt = useResortPrompt();

  const handleConfirm = () => {
    const onConfirm = prompt?.onConfirm;
    // Dismiss first so the dialog closes even if the sort throws.
    clearResortPrompt();
    onConfirm?.();
  };

  return (
    <ConfirmDialog
      visible={!!prompt}
      title={prompt?.title ?? ''}
      message={prompt?.message}
      confirmLabel="Yes"
      cancelLabel="No"
      onConfirm={handleConfirm}
      onCancel={clearResortPrompt}
    />
  );
}
