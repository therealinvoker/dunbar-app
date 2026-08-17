import { useSyncExternalStore } from 'react';

import {
  getAppActive,
  getVisibleSurface,
  isSurfaceVisible,
  subscribeAppActive,
  subscribeVisibleSurface,
  type SurfaceName,
} from '@/lib/surface-visibility';

/**
 * Is `surface`'s content worth computing right now — i.e. is that tab the one on screen, in a
 * foregrounded app?
 *
 * Two independent subscriptions, both module-level singletons (see `lib/surface-visibility`), so a tree
 * that has visited every tab costs two listeners rather than one `AppState` subscription per loader.
 *
 * The FOREGROUND half applies to every caller, gated or not: while the app is in the background nothing
 * is on screen, so no reactive loader has a reader. (`inactive` — the iOS app-switcher sliver — counts as
 * foregrounded, so a screen the user is looking through never goes stale.) The SURFACE half is opt in:
 * `undefined` always answers true, which is what makes this safe to adopt loader by loader. Ditto when the
 * active surface is unknown — no host mounted, onboarding, or a modal over the tabs — where the gate opens
 * rather than guessing.
 */
export function useSurfaceVisible(surface: SurfaceName | undefined): boolean {
  const active = useSyncExternalStore(subscribeVisibleSurface, getVisibleSurface, getVisibleSurface);
  const foregrounded = useSyncExternalStore(subscribeAppActive, getAppActive, getAppActive);
  if (!foregrounded) return false;
  return isSurfaceVisible(surface, active);
}
