import { useMemo, useSyncExternalStore } from 'react';
import { Platform, useColorScheme } from 'react-native';

import {
  type AvatarTint,
  avatarTintsFor,
  BrightColors,
  BrightDarkColors,
  type CircleColorSet,
  circlePaletteFor,
  type CircleTheme,
  DarkColors,
  LightColors,
  type Palette,
  type RingEmphasis,
  ringEmphasisFor,
} from '@/constants/theme';
import { getCirclesSync } from '@/data/circles';
import { getSettingSync, setSetting } from '@/data/repository';
import { getVersion, subscribe as subscribeStore } from '@/data/store';
import { type CircleDef, deriveTint, sortCircles } from '@/lib/circles';

/** User-selectable appearance: follow the OS, or force light/dark. */
export type ThemePref = 'system' | 'light' | 'dark';

const THEME_PREF_KEY = 'theme_pref';

// Module-level store so every `useColors()` call reacts to a preference change
// without threading a context through the whole tree. Initialized synchronously
// from the database at startup via `loadThemePrefSync()`.
let themePref: ThemePref = 'system';
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ThemePref {
  return themePref;
}

/**
 * Desktop bridge (web-only; a no-op on native): publish the current theme preference on
 * `window.__dunbarThemePref` so the Electron shell — which polls the app view alongside the route and
 * overlay-open counters (see dunbar-desktop `renderer.js`) — can flip the native chrome's
 * `prefers-color-scheme` via `nativeTheme.themeSource` to match the in-app theme. Guarded on
 * `Platform.OS === 'web'` exactly like `requestOpenSync`/`DesktopNavBridge`, so plain mobile is
 * unaffected and non-desktop web simply sets an unread global.
 */
function publishThemePrefToDesktop(pref: ThemePref): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  (window as unknown as { __dunbarThemePref?: ThemePref }).__dunbarThemePref = pref;
}

/** Load the saved preference synchronously, before the first render. */
export function loadThemePrefSync(): void {
  const saved = getSettingSync(THEME_PREF_KEY);
  if (saved === 'light' || saved === 'dark' || saved === 'system') {
    themePref = saved;
  }
  // Announce the boot value to the desktop shell so the chrome matches on first load.
  publishThemePrefToDesktop(themePref);
}

/** Update the preference, notify subscribers immediately, and persist it. */
export function setThemePref(pref: ThemePref): void {
  if (pref === themePref) return;
  themePref = pref;
  emit();
  // Mirror the change to the desktop chrome (no-op off desktop-web) so an in-app toggle flips it live.
  publishThemePrefToDesktop(pref);
  void setSetting(THEME_PREF_KEY, pref);
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// ── Desktop OS-appearance bridge (web-only) ─────────────────────────────────────────────────────
// The desktop shell hosts this app in a <webview> whose `prefers-color-scheme` it forces via CDP
// media emulation (dunbar-desktop main.js `applyAppViewColorScheme`). That keeps
// `matchMedia('(prefers-color-scheme: dark)').matches` truthful, but CDP media emulation does NOT
// dispatch a `change` event — and react-native-web's `useColorScheme()` re-renders ONLY on that event
// (see its Appearance.addChangeListener). So a live OS Light↔Dark switch left the app view stale until
// a manual reload. To make it update live, the shell ALSO publishes the resolved scheme on
// `window.__dunbarColorScheme` and fires a `dunbar-color-scheme` window event on every change; we
// subscribe to that here and prefer it for the 'system' case. Off desktop (mobile / plain web) the
// global is absent, so we fall back to `useColorScheme()` exactly as before.

const DESKTOP_COLOR_SCHEME_EVENT = 'dunbar-color-scheme';

function readDesktopColorScheme(): 'light' | 'dark' | null {
  if (typeof window === 'undefined') return null;
  const v = (window as unknown as { __dunbarColorScheme?: string }).__dunbarColorScheme;
  return v === 'light' || v === 'dark' ? v : null;
}

function subscribeDesktopColorScheme(cb: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  window.addEventListener(DESKTOP_COLOR_SCHEME_EVENT, cb);
  return () => window.removeEventListener(DESKTOP_COLOR_SCHEME_EVENT, cb);
}

/** The desktop shell's forced OS/effective color scheme, or null when this isn't the desktop shell. */
function useDesktopColorScheme(): 'light' | 'dark' | null {
  return useSyncExternalStore(subscribeDesktopColorScheme, readDesktopColorScheme, () => null);
}

/** Resolve dark/light from the preference, deferring to the OS when 'system'. */
function useResolvedDark(): boolean {
  const pref = useThemePref();
  const system = useColorScheme();
  const desktopScheme = useDesktopColorScheme();
  if (pref === 'light') return false;
  if (pref === 'dark') return true;
  // 'system': prefer the desktop shell's explicit signal (its media-emulation `change` events don't
  // reach react-native-web, so `useColorScheme()` alone wouldn't update live), else defer to the OS.
  if (desktopScheme) return desktopScheme === 'dark';
  return system === 'dark';
}

/**
 * Resolve the active base color palette. Both named circle themes follow the
 * light/dark preference: Earthtone is cream (light) / warm dark, Bright is
 * crisp white (light) / cool dark. So Bright's background is white in light
 * mode and dark in dark mode. Ring colors are handled separately by
 * `useCircleColors()`.
 */
export function useColors(): Palette {
  const bright = useCircleTheme() === 'bright';
  const dark = useResolvedDark();
  if (bright) return dark ? BrightDarkColors : BrightColors;
  return dark ? DarkColors : LightColors;
}

/**
 * True when the resolved base palette is dark. Follows the light/dark
 * preference for both named themes, so the status bar and light/dark-tinted
 * components stay in step with the actual background.
 */
export function useIsDark(): boolean {
  return useResolvedDark();
}

/**
 * Emphasis levels for the concentric rings diagram, resolved for the active
 * appearance (see `RingEmphasis`). Follows the same light/dark preference as
 * `useColors`, so the focused/recessive contrast holds on both backgrounds.
 */
export function useRingEmphasis(): RingEmphasis {
  return ringEmphasisFor(useResolvedDark());
}

/**
 * Build a memoized StyleSheet from a palette-aware factory. Pass a module-scope
 * factory (stable identity) so styles only rebuild when the palette changes.
 */
export function useThemedStyles<T>(factory: (c: Palette) => T): T {
  const colors = useColors();
  return useMemo(() => factory(colors), [factory, colors]);
}

// ── Named circle theme ──────────────────────────────────────────────────────
// A SEPARATE axis from light/dark appearance above: it only swaps the circle
// ring colors (Earthtone ↔ Bright) and is orthogonal to the OS scheme. Its own
// module-level store mirrors the theme-pref pattern so every `useCircleColors()`
// reacts to a change without threading a context. Persisted under its own key
// and initialized synchronously at startup via `loadCircleThemeSync()`.

const CIRCLE_THEME_KEY = 'circle_theme';

// Bright is the default look; users who haven't picked a theme get it, and the
// saved value (if any) still wins via `loadCircleThemeSync`.
let circleTheme: CircleTheme = 'bright';
const circleListeners = new Set<() => void>();

function emitCircle(): void {
  circleListeners.forEach((l) => l());
}

function subscribeCircle(cb: () => void): () => void {
  circleListeners.add(cb);
  return () => {
    circleListeners.delete(cb);
  };
}

function getCircleSnapshot(): CircleTheme {
  return circleTheme;
}

/** Load the saved named circle theme synchronously, before the first render. */
export function loadCircleThemeSync(): void {
  const saved = getSettingSync(CIRCLE_THEME_KEY);
  if (saved === 'earthtone' || saved === 'bright') {
    circleTheme = saved;
  }
}

/** Update the named circle theme, notify subscribers immediately, and persist it. */
export function setCircleTheme(theme: CircleTheme): void {
  if (theme === circleTheme) return;
  circleTheme = theme;
  emitCircle();
  void setSetting(CIRCLE_THEME_KEY, theme);
}

export function useCircleTheme(): CircleTheme {
  return useSyncExternalStore(subscribeCircle, getCircleSnapshot, getCircleSnapshot);
}

/** Initials-avatar tint palette for the active named theme. */
export function useAvatarTints(): readonly AvatarTint[] {
  return avatarTintsFor(useCircleTheme());
}

// ── Dynamic circle registry views ───────────────────────────────────────────
// The circle list is a runtime registry (built-ins + user-created). These hooks
// resolve it into ready-to-render views: the registry metadata (label, order,
// cadence, limit) plus a theme-resolved `color`/`tint`. Built-ins follow the
// active named ring palette (Earthtone / Bright); user circles use their stored
// color. Reactive to BOTH the named-theme store and the DB store version, so a
// theme switch OR an add-circle refreshes every consumer.

/** A circle definition plus its resolved ring color for the active theme. */
export type CircleView = CircleDef & CircleColorSet;

/** Resolve a registry list into ordered, theme-colored views. */
export function resolveCircleViews(defs: CircleDef[], theme: CircleTheme): CircleView[] {
  // Index the named (built-in) palette by arbitrary key; entries are undefined
  // for user circles, which supply their own color below.
  const palette = circlePaletteFor(theme) as Record<string, CircleColorSet | undefined>;
  return sortCircles(defs).map((def) => {
    // A user circle carries its own color; a built-in follows the named palette.
    if (def.color) {
      return { ...def, color: def.color, tint: def.tint ?? deriveTint(def.color) };
    }
    const named = palette[def.key];
    if (named) return { ...def, color: named.color, tint: named.tint };
    // Unknown / palette-less built-in (shouldn't happen): neutral stone fallback.
    return { ...def, color: '#9C948A', tint: '#E3DDD2' };
  });
}

/** The ordered circle views (closest → most distant), reactive to theme + data. */
export function useCircles(): CircleView[] {
  const theme = useCircleTheme();
  const version = useSyncExternalStore(subscribeStore, getVersion, getVersion);
  return useMemo(
    () => resolveCircleViews(getCirclesSync(), theme),
    // `version` gates re-resolution when the registry changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme, version],
  );
}

/** A key → view map, for `circleColors[person.circle]`-style lookups. */
export function useCircleMap(): Record<string, CircleView> {
  const list = useCircles();
  return useMemo(() => Object.fromEntries(list.map((v) => [v.key, v])), [list]);
}

/**
 * The active circle ring colors keyed by circle key, reactive to the named
 * theme AND the registry. Superset of the old palette: each entry also carries
 * the circle's label/order/cadence, so consumers can read `.color`, `.tint`,
 * `.label`, etc. from one map.
 */
export function useCircleColors(): Record<string, CircleView> {
  return useCircleMap();
}
