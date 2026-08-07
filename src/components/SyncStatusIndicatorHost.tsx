import { useSegments } from 'expo-router';

import { SyncStatusIndicator } from '@/components/SyncStatusIndicator';

/** expo-router group that hosts the five bottom tabs (`src/app/(tabs)/`). */
const TABS_GROUP = '(tabs)';

/**
 * True only when a bottom TAB is the GLOBALLY-focused surface. On a tab the
 * segments are `['(tabs)', '<tab>']`; a modal/overlay pushed on top (e.g.
 * `/person/[id]`) reports the modal's OWN segments, and a cold-started deep link
 * like `/friend-update/[token]` reports that route as the base — in every non-tab
 * case the head is not `(tabs)`, so this is false. Mirrors
 * `activeTabFromSegments` in `GlobalSearchHost`, but keeps EVERY tab (including
 * Where) since the sync chip has no per-tab suppression.
 */
export function onTabSurface(segments: readonly string[] | undefined): boolean {
  return (
    !!segments &&
    segments[0] === TABS_GROUP &&
    typeof segments[1] === 'string' &&
    segments[1].length > 0
  );
}

/**
 * ROOT host that gates the non-blocking "Syncing…" chip on the focused route.
 *
 * The chip is a status hint for the MAIN app surfaces (the bottom tabs); it must
 * never paint over a modal/overlay drawer — the friend-update responder,
 * `/person/[id]`, onboarding, the sync-review screen, etc. — where it would cover
 * the drawer's header/title/controls (the reported bug on the "Already shared" /
 * "Shared" responder screens).
 *
 * Why gate by ROUTE rather than `zIndex`: the chip is a root-tree absolute overlay
 * mounted as a sibling of the `<Stack>`. It is native-only (driven solely by the
 * paired call-home, which is inert on web). On native a drawer is a native-stack
 * screen presented ABOVE the root in its own view controller, OR — for a
 * cold-started deep link like the friend-update responder — the drawer IS the base
 * screen sharing the root's window. In neither case can a lower `zIndex` push the
 * chip under the drawer, so we do what `GlobalSearchHost` already does for the
 * global search: read the globally-focused segments and render the chip only while
 * a bottom tab is on screen. (On web the chip never renders anyway, and the
 * `Dialog` is a `position: fixed` portal at `DIALOG_Z_INDEX` = 1150, far above the
 * chip's 50, so a Dialog would already cover it.)
 */
export function SyncStatusIndicatorHost() {
  const segments = useSegments() as readonly string[];
  if (!onTabSurface(segments)) return null;
  return <SyncStatusIndicator />;
}
