/**
 * DOM helper for MapLibre's compact attribution control — kept as a tiny,
 * maplibre-free module so it can be unit-tested in jsdom without booting a real
 * WebGL map (the map itself can't init in jsdom, see `WhereMap.web.tsx`).
 *
 * WHY THIS EXISTS: with `attributionControl: { compact: true }` MapLibre renders
 * the attribution EXPANDED on load — it adds `maplibregl-compact-show`, so the
 * full "© CARTO, © OpenStreetMap contributors" text shows by default and clashes
 * with the bottom "Find friends … on LinkedIn" tray. We collapse it back to just
 * the ⓘ toggle. We must NOT remove attribution (OSM/CARTO require it) — only
 * minimize it; a click on the ⓘ re-expands the full text.
 */

/** Selector for MapLibre's compact attribution container (`<details>`). */
export const COMPACT_ATTRIB_SELECTOR = '.maplibregl-ctrl-attrib.maplibregl-compact';
/** Class MapLibre toggles to SHOW (expand) the full attribution text. */
export const COMPACT_SHOW_CLASS = 'maplibregl-compact-show';

/**
 * Collapse the compact attribution to just the ⓘ button by removing the
 * `maplibregl-compact-show` class MapLibre adds on load.
 *
 * This leaves the control in the EXACT resting state a user reaches by clicking
 * the ⓘ to collapse: `maplibregl-compact-show` removed, `open` attribute kept
 * (MapLibre drives visibility via the class, not the `<details open>` attribute,
 * and keeping `open` means the FIRST ⓘ click expands in one click rather than
 * needing two). The ⓘ toggle therefore keeps working and the full attribution
 * text stays reachable — only the DEFAULT is now minimized.
 *
 * Idempotent: does nothing (returns false) if the control isn't present yet or
 * is already collapsed, so it's safe to call from multiple map lifecycle hooks.
 *
 * @param root - the map host element (or document) to search within.
 * @returns true if it collapsed an expanded control, false otherwise.
 */
export function collapseCompactAttribution(root: ParentNode | null | undefined): boolean {
  if (!root) return false;
  const el = root.querySelector(COMPACT_ATTRIB_SELECTOR);
  if (!el || !el.classList.contains(COMPACT_SHOW_CLASS)) return false;
  el.classList.remove(COMPACT_SHOW_CLASS);
  el.setAttribute('open', '');
  return true;
}
