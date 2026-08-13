import { useNavigation } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

/**
 * Web-only presentation wiring shared by the desktop DRAWER-ONLY overlay routes
 * (`/person-overlay/[id]` and `/request-info-overlay`). Both reuse an existing
 * opaque in-app screen but present it OVER the Electron chrome's Assistant view:
 * the app page is made TRANSPARENT so the `<webview>` composites transparently
 * and the Assistant shows THROUGH the drawer's dim scrim, and the shell's
 * prime-then-reveal (open) + hide-then-lower (dismiss) fronting is driven by the
 * readiness / dismiss signals published here.
 *
 * This is the SINGLE source of truth for those signals — do not duplicate it per
 * route. Everything here is web-only and a no-op on native (the overlay routes
 * are never navigated to on native).
 */
export function useDesktopOverlayPresentation(): void {
  useTransparentPageBackground();
  useOverlayReadySignal();
  useOverlayDismissSignal();
  useOverlayStackDepthSignal();
}

/**
 * Force the document page background transparent while mounted, then restore it on
 * unmount. Expo Web paints an opaque root (`app.json` backgroundColor), which would
 * otherwise show through the webview instead of the chrome behind it. The drawer +
 * scrim (both `position: fixed` in `SidePanel`) keep painting on top; only the page
 * gutters go transparent. No-op off web.
 */
function useTransparentPageBackground(): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const targets: HTMLElement[] = [
      document.documentElement,
      document.body,
      document.getElementById('root'),
      document.getElementById('root')?.firstElementChild as HTMLElement | null,
    ].filter((el): el is HTMLElement => el instanceof HTMLElement);

    const previous = targets.map((el) => el.style.backgroundColor);
    for (const el of targets) el.style.backgroundColor = 'transparent';

    return () => {
      targets.forEach((el, i) => {
        el.style.backgroundColor = previous[i];
      });
    };
  }, []);
}

/**
 * Readiness handshake for the Electron desktop shell. The shell fronts the app
 * <webview> over the Assistant chrome once this overlay is ready, so it lifts a
 * webview that already holds the transparent overlay DOM rather than one still
 * showing the prior tab (Circles).
 *
 * CRITICAL — must NOT depend on paint/rAF: the shell keeps the webview occluded
 * (`#view-app.occluded-by-chrome { visibility: hidden }`) until it lifts, and
 * Chromium throttles/pauses `requestAnimationFrame` for a hidden/occluded guest.
 * A rAF-gated flag therefore never fires while occluded → the shell's readyCheck
 * never passes → the drawer never appears (a deadlock: waiting for a paint that
 * can't happen while hidden). So we set the flag in a plain `useEffect`, which
 * runs on React COMMIT via the task queue regardless of visibility. Because the
 * transparent-page effect above runs earlier in the SAME commit, the flag going
 * true means the transparent DOM is already applied — so the first frame the shell
 * paints after lifting is the overlay, not the prior tab. Cleared on unmount so a
 * later front re-arms the handshake. No-op off web (only the shell reads it).
 */
function useOverlayReadySignal(): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis === 'undefined') return;

    (globalThis as { __dunbarOverlayReady?: boolean }).__dunbarOverlayReady = true;

    return () => {
      (globalThis as { __dunbarOverlayReady?: boolean }).__dunbarOverlayReady = false;
    };
  }, []);
}

/**
 * DISMISS handshake, symmetric to `useOverlayReadySignal` but for teardown.
 *
 * Closing the drawer navigates the webview BACK to the tab underneath (Circles).
 * That repaint happens INSIDE the webview while the shell still has it fronted
 * (`assistant-fronted`, on top of the Assistant), so for a frame the tab paints
 * over the Assistant — the dismiss flash — before the shell's route poll notices
 * and lowers the webview.
 *
 * To beat that repaint we announce the dismiss at its very START, before the back
 * navigation commits, via React Navigation's `beforeRemove` listener (fires for
 * EVERY dismiss path — scrim tap, ✕, Escape, router.back — since they all remove
 * this screen). We both:
 *   1. fire an IMMEDIATE event-based nudge to the Electron host (`__dunbarNotifyHost`
 *      → `ipcRenderer.sendToHost` → the shell hides the webview `opacity:0` at once),
 *      so the hide lands before the tab repaints rather than up to a poll-interval
 *      later; and
 *   2. set `globalThis.__dunbarOverlayDismissing = true` as the polled FALLBACK the
 *      shell's fronting watcher reads, in case the bridge is unavailable.
 * We also clear `__dunbarOverlayReady` here so a stale "ready" can't re-arm a lift
 * mid-dismiss. On (re)mount the dismissing flag is reset to false so a fresh open is
 * never mistaken for a dismiss in progress. No-op off web (only the shell reads these).
 */
function useOverlayDismissSignal(): void {
  const navigation = useNavigation();
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis === 'undefined') return;

    const g = globalThis as {
      __dunbarOverlayDismissing?: boolean;
      __dunbarOverlayReady?: boolean;
      __dunbarNotifyHost?: (message: string) => void;
    };
    // A fresh open must not look like a dismiss already in progress.
    g.__dunbarOverlayDismissing = false;

    const signalDismiss = () => {
      g.__dunbarOverlayDismissing = true;
      g.__dunbarOverlayReady = false;
      // Immediate, event-based hint so the host hides the webview before the tab repaints; the flag
      // above is the polling fallback. Guarded — the bridge only exists inside the Electron shell.
      g.__dunbarNotifyHost?.('overlay-dismissing');
    };

    const unsubscribe = navigation.addListener('beforeRemove', signalDismiss);

    return () => {
      unsubscribe();
      // The overlay is gone; clear readiness so the next front re-arms it from scratch.
      g.__dunbarOverlayReady = false;
    };
  }, [navigation]);
}

/**
 * Publish how many desktop overlay screens are currently stacked on `globalThis.__dunbarOverlayDepth`,
 * the source of truth the Electron shell's fronting watcher reads to distinguish a STACKED CHILD POP from
 * a real teardown.
 *
 * The friend drawer can PUSH a second `/person-overlay/<child>` on top of a parent `/person-overlay/
 * <parent>` (tapping a linked family member). Dismissing the CHILD fires `beforeRemove` for that child
 * exactly like any dismiss — which sets `__dunbarOverlayDismissing` and nudges the host — but it pops
 * back to the still-transparent PARENT overlay, which must stay fronted. The shell keeps the front armed
 * when this depth is ≥ 2 at the dismiss and only lowers when the LAST overlay (depth ≤ 1) leaves.
 *
 * The count lives at MODULE scope because it spans multiple mounted overlay screens (both this route and
 * `/request-info-overlay` use this hook), not any single component. On unmount, if a parent overlay is
 * still mounted beneath (depth ≥ 1 after decrementing), we also CLEAR the dismissing flag the departing
 * child set: that child's dismiss was a pop back to the parent, not a teardown, so the shell's polled
 * fallback must not keep seeing the re-exposed parent as "dismissing". Web-only — overlay routes are
 * never mounted on native, so the depth is simply never published there.
 */
let overlayStackDepth = 0;

function useOverlayStackDepthSignal(): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis === 'undefined') return;

    const g = globalThis as {
      __dunbarOverlayDepth?: number;
      __dunbarOverlayDismissing?: boolean;
    };

    overlayStackDepth += 1;
    g.__dunbarOverlayDepth = overlayStackDepth;

    return () => {
      overlayStackDepth = Math.max(0, overlayStackDepth - 1);
      g.__dunbarOverlayDepth = overlayStackDepth;
      // A parent overlay is still mounted beneath this one → this was a stacked child pop, not a real
      // teardown. The child's `beforeRemove` set `__dunbarOverlayDismissing = true`; clear it so the
      // shell's polled fallback doesn't mistake the re-exposed parent drawer for one that's leaving.
      if (overlayStackDepth >= 1) {
        g.__dunbarOverlayDismissing = false;
      }
    };
  }, []);
}
