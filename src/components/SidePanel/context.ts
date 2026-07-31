import { createContext, useContext } from 'react';

/**
 * True for the subtree rendered INSIDE a web {@link SidePanel} drawer.
 *
 * The drawer is a fixed right-hand panel that does NOT sit behind the Electron
 * nav rail, so descendants (notably {@link Screen}) must SKIP the desktop rail
 * inset. Without this, `Screen`'s rail-width left padding would cram the drawer's
 * content into a narrow right strip and leave a large dead gap on the left —
 * cards/rows never reaching the panel edges. Defaults to `false`: on native the
 * SidePanel is a null stub (children never render) and a standalone browser has
 * no rail, so the inset stays a no-op there.
 */
export const SidePanelContext = createContext(false);

/** Whether the current subtree is rendered inside a web SidePanel drawer. */
export function useInsideSidePanel(): boolean {
  return useContext(SidePanelContext);
}
