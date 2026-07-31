import { useSyncExternalStore } from 'react';

/**
 * Tiny process-wide registry of "is a right-hand `SidePanel` overlay currently
 * open?".
 *
 * WHY: the global header search (`GlobalSearch`, mounted top-right in the tabs
 * layout) and an inline `SidePanel` slide-out (e.g. the Share-circle panel
 * rendered *inside* the Circles tab screen) live in DIFFERENT stacking
 * contexts. The search box is a later sibling of the `<Tabs>` navigator, so its
 * layer paints ABOVE the tab screen's subtree — which means a `position:fixed`
 * panel nested in that subtree can't out-`zIndex` the search box (it's trapped
 * in the screen's context). Rather than fight the stacking contexts with
 * ever-larger z-indexes, we suppress the global search while ANY overlay is
 * open — searching underneath a full-height slide-out doesn't make sense, and
 * this is a single durable rule every current/future `SidePanel` inherits for
 * free (route-based overlays already sit above the search, so hiding it there
 * is a harmless no-op).
 *
 * The count (not a boolean) tolerates nested overlays — e.g. a `PeoplePicker`
 * opened on top of another panel — so the search only reappears once the LAST
 * overlay closes.
 */
let openCount = 0;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

/**
 * Mark an overlay as open and return a one-shot release. The release is
 * idempotent, so a double-invoke (e.g. React effect cleanup racing an unmount)
 * never drives the count negative.
 */
export function registerOverlayOpen(): () => void {
  openCount += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openCount = Math.max(0, openCount - 1);
    emit();
  };
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = (): boolean => openCount > 0;

/** Subscribe to whether any `SidePanel` overlay is currently open. */
export function useAnyOverlayOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
