import { useEffect } from 'react';
import { Platform } from 'react-native';

import { captureEvent } from '@/lib/analytics';

/**
 * Desktop (Electron web) ANALYTICS bridge — the guest→host counterpart of `DesktopWriteBridge`'s
 * `__dunbarCreateFriend` and `DesktopSyncBridge`'s `__dunbarSyncDevices`. It exposes a single
 * `window.__dunbarCaptureEvent(event, properties)` hook so the Electron main process can forward
 * shell-only product milestones INTO the app's one analytics pipeline (see `@/lib/analytics`).
 *
 * ── WHY A BRIDGE AT ALL ──────────────────────────────────────────────────────
 * The desktop PAIRING flow (show QR → phone scans → pull/merge → paired) lives entirely in the
 * Electron shell (`dunbar-desktop/main.js`, `renderer/renderer.js`), which has NO PostHog client —
 * so none of it was ever measurable. The app view embedded in the same window DOES own the (consent-
 * gated, deduped, batched) PostHog SDK. Routing the shell's milestones through this hook means:
 *   - consent is honored for free — `captureEvent` is a silent no-op until consent resolves to ON;
 *   - every forwarded event inherits `globalProperties()` (so `is_desktop:true`, `platform:'web'`,
 *     the OTA identity) exactly like a native-fired event — the desktop funnel lines up with the app's;
 *   - there is still ONE pipeline and one identity, never a second shell-side client double-counting.
 *
 * The hook is intentionally dumb: it validates the event name, forwards everything else to
 * `captureEvent`, and never throws back across `executeJavaScript`. All the "when does a milestone
 * fire / is a pairing actually active" policy lives in the shell (`main.js`), next to the events it
 * observes. Web/desktop only; a no-op on native (renders null), like its sibling bridges.
 */
export function DesktopAnalyticsBridge() {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarCaptureEvent?: (event: string, properties?: Record<string, unknown>) => void;
    };
    w.__dunbarCaptureEvent = (event, properties) => {
      // The shell is the only caller, but treat its input defensively: a non-string/empty event is
      // dropped, and a non-object `properties` collapses to `{}` so a bad forward can never throw
      // (an exception here would surface as a rejected `executeJavaScript` in main).
      if (typeof event !== 'string' || event === '') return;
      const props = properties && typeof properties === 'object' ? properties : {};
      void captureEvent(event, props);
    };
    return () => {
      delete w.__dunbarCaptureEvent;
    };
  }, []);

  return null;
}
