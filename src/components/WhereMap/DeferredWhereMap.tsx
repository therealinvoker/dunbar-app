import { useEffect, useState } from 'react';
import { InteractionManager, View } from 'react-native';

import { WhereMap, type WhereMapProps } from './WhereMap';

/**
 * Mounts the real {@link WhereMap} only AFTER the current interactions settle,
 * rendering a neutral map-colored placeholder in the meantime.
 *
 * Why: the native map is the single most expensive thing on the Where tab. The
 * first time it renders it (a) lazily `require`s `expo-maps` — a ~400ms one-time
 * native-module registration — and (b) spins up MapKit's renderer. Mounting it
 * synchronously the instant the tab's data arrives put that cost right on the
 * tab-transition / first-interaction path, so the Where tab's first visit felt
 * sluggish (~450ms) while every other tab mounts in <120ms.
 *
 * Deferring one frame via `InteractionManager.runAfterInteractions` lets the tab
 * transition and the surrounding chrome (header, search, event card, scrubber)
 * paint immediately; the map then fades in a beat later. The placeholder reuses
 * the caller's `style` (the map's own `surfaceAlt` background), so the map area
 * is a calm, correctly-sized surface throughout — a graceful fill-in, never a
 * flash of broken/empty content.
 */
export function DeferredWhereMap(props: WhereMapProps): React.ReactNode {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const handle = InteractionManager.runAfterInteractions(() => setReady(true));
    return () => handle.cancel();
  }, []);

  // Mirror WhereMap's own "no pins → render nothing" contract so a deferred mount
  // never leaves an empty placeholder rectangle where the real map would be null.
  if (props.markers.length === 0) return null;

  if (!ready) return <View style={props.style} />;

  return <WhereMap {...props} />;
}
