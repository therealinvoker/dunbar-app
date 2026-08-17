import { useEffect } from 'react';

import { useActiveTabName } from '@/components/GlobalSearch/GlobalSearchHost';
import { setVisibleSurface, type SurfaceName } from '@/lib/surface-visibility';

/** The five bottom tabs, as route names. Anything else resolves to "unknown" (→ gate stays open). */
const TAB_SURFACES: readonly string[] = ['circles', 'today', 'where', 'insights', 'settings'];

function asSurfaceName(tab: string | undefined): SurfaceName | undefined {
  return tab !== undefined && TAB_SURFACES.includes(tab) ? (tab as SurfaceName) : undefined;
}

/**
 * The single router-aware publisher for `lib/surface-visibility` — mounted ONCE at the root layout
 * beside `GlobalSearchHost`, renders nothing.
 *
 * It reuses `useActiveTabName()` (expo-router `useSegments()` → the GLOBALLY-focused leaf route) rather
 * than a per-screen focus hook, for the reason spelled out on that helper: segments are the one
 * canonical answer even when several `(tabs)` entries are stacked, and they resolve on first paint with
 * no navigation-container-ref race. A modal over the tabs, onboarding, or an uninitialized navigator all
 * resolve to `undefined`, which the gate reads as "visibility unknown → recompute everything", i.e.
 * exactly the pre-gate behaviour.
 *
 * Publishing from an EFFECT (not inline during render) keeps the store mutation out of the render pass,
 * so a gated loader can never observe a half-applied navigation.
 */
export function SurfaceVisibilityHost(): null {
  const activeTab = useActiveTabName();
  const surface = asSurfaceName(activeTab);

  useEffect(() => {
    setVisibleSurface(surface);
  }, [surface]);

  // Leaving the tree (root teardown) must not pin the last tab as "visible" forever.
  useEffect(
    () => () => {
      setVisibleSurface(undefined);
    },
    [],
  );

  return null;
}
