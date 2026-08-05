/**
 * Dunbar design tokens — extracted from the design files. A single warm
 * "editorial" palette with a matching dark variant; the active palette follows
 * the system color scheme via the `useColors` / `useThemedStyles` hooks.
 *
 * Note: components must read colors through those hooks (not import a static
 * `Colors` object) so styles re-resolve when the scheme changes.
 */

export const LightColors = {
  bg: '#F4EEE3',
  surface: '#FCFAF4',
  surfaceAlt: '#F7F2E8',
  ink: '#2A2521',
  inkSecondary: '#6F665C',
  muted: '#8C8278',
  faint: '#A89E92',
  faintest: '#B3A99C',
  accent: '#C0714B',
  accentSoft: '#E7C9B6',
  accentWash: '#F1E0D3',
  sage: '#7C8B6B',
  sageInk: '#566239',
  danger: '#C0392B',
  dangerWash: '#F6DEDA',
  // Warm amber "attention" accent — the solid form of the app-wide amber focus
  // ring (`--focus-ring` in global.css). Used for attention/warning borders (e.g.
  // the Suggested-updates card) so they read consistently with the focus outline.
  amber: '#D98324',
  // Faint backdrop watermark (bullseye + wordmark) — very light grey on light.
  watermark: '#EFEAE0',
  border: 'rgba(42,37,33,0.07)',
  borderStrong: 'rgba(42,37,33,0.12)',
  white: '#FFFFFF',
} as const;

export const DarkColors = {
  bg: '#1A1917',
  surface: '#252422',
  surfaceAlt: '#2C2B29',
  ink: '#F4EEE3',
  inkSecondary: '#D6D2CB',
  muted: '#A89E92',
  faint: '#C1BAB4',
  faintest: '#DBCFBC',
  accent: '#E09570',
  accentSoft: '#F2CDC3',
  accentWash: '#F6E0D8',
  sage: '#9CB38A',
  sageInk: '#D4E1BD',
  danger: '#E8705F',
  dangerWash: '#3A2320',
  // Lightened amber for dark surfaces (see LightColors.amber).
  amber: '#E8A24D',
  // Faint backdrop watermark — dark grey on the near-black background.
  watermark: '#26251F',
  border: 'rgba(255,255,255,0.1)',
  borderStrong: 'rgba(255,255,255,0.15)',
  white: '#FFFFFF',
} as const;

/**
 * "Bright" base palette — the full look that pairs with the Bright circle
 * ring colors: a crisp WHITE background (instead of Earthtone's cream) with
 * cool, light-appropriate surfaces, near-black ink, and a bold blue accent.
 * Selecting Bright applies this base regardless of the light/dark preference
 * (see `useColors`), so Bright reads as one coherent bright/white theme. Shares
 * the `Palette` shape so every consumer resolves it through the theme hooks.
 */
export const BrightColors = {
  bg: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceAlt: '#F4F6F9',
  ink: '#1B1D21',
  inkSecondary: '#565B63',
  muted: '#787E88',
  faint: '#9AA0AA',
  faintest: '#C3C8D0',
  accent: '#2F6FE0',
  accentSoft: '#BBD1F7',
  accentWash: '#E8F0FE',
  sage: '#3E9B54',
  sageInk: '#2E6E3D',
  danger: '#E23B3B',
  dangerWash: '#FBE0E0',
  // Warm amber "attention" accent (see LightColors.amber) — kept identical so the
  // attention border reads the same amber across the Bright/white theme.
  amber: '#D98324',
  // Faint backdrop watermark — very light grey on the white background.
  watermark: '#F4F4F4',
  border: 'rgba(20,22,26,0.08)',
  borderStrong: 'rgba(20,22,26,0.14)',
  white: '#FFFFFF',
} as const;

/**
 * Dark counterpart of `BrightColors` — used when the Bright theme is active AND
 * the appearance is dark, so the background is dark (not white) in dark mode.
 * Cool/neutral dark (not Earthtone's warm dark) with the same bold blue accent,
 * so Bright stays coherent across light/dark.
 */
export const BrightDarkColors = {
  bg: '#0E1116',
  surface: '#171B22',
  surfaceAlt: '#1F242D',
  ink: '#EDEFF3',
  inkSecondary: '#C2C7D0',
  muted: '#9198A3',
  faint: '#767D89',
  faintest: '#5A616C',
  accent: '#4C8DF0',
  accentSoft: '#22314A',
  accentWash: '#182338',
  sage: '#5BB56F',
  sageInk: '#BFE4C7',
  danger: '#F0685A',
  dangerWash: '#2A1B1A',
  // Lightened amber for dark surfaces (see LightColors.amber).
  amber: '#E8A24D',
  // Faint backdrop watermark — dark grey on the near-black background.
  watermark: '#191D24',
  border: 'rgba(255,255,255,0.1)',
  borderStrong: 'rgba(255,255,255,0.16)',
  white: '#FFFFFF',
} as const;

/** Shape shared by both palettes; consumers depend on this, not a concrete one. */
export type Palette = { readonly [K in keyof typeof LightColors]: string };

/**
 * Circle / ring identity metadata (Inner -> Network). `label` is the full
 * display name; `shortLabel` is a compact form used in tight UI like segmented
 * pickers. This is theme-INDEPENDENT — the ring COLORS live in the named circle
 * palettes below and must be read through `useCircleColors()` so they follow the
 * active named theme (Earthtone / Bright).
 */
export const CircleColors = {
  // The intake holding group: newly-added device contacts land here for triage
  // until the user files them into a ring. Pinned first; only shown when it has
  // members (see the Circles pager).
  new: { key: 'new', label: 'New', shortLabel: 'New', limit: 1500 },
  inner: { key: 'inner', label: 'Inner', shortLabel: 'Inner', limit: 5 },
  close: { key: 'close', label: 'Close', shortLabel: 'Close', limit: 15 },
  friends: { key: 'friends', label: 'Friends', shortLabel: 'Friends', limit: 50 },
  acquaintances: { key: 'acquaintances', label: 'Acquaintances', shortLabel: 'Acquaintance', limit: 150 },
  // The outermost holding group: everyone imported but not yet sorted into a
  // ring. Not drawn in the circles diagram — surfaced as a folder to triage.
  network: { key: 'network', label: 'Network', shortLabel: 'Network', limit: 1500 },
} as const;

/**
 * A circle key. Circles are a dynamic registry now (built-ins + user-created),
 * so this is any string — the value stored in `people.circle` and referenced by
 * a `circles` registry row (see `@/lib/circles`). `BuiltinCircleKey` names the
 * original five for the static metadata / palettes below.
 */
export type CircleKey = string;

/** The built-in five circle keys — used to type the static palettes. */
export type BuiltinCircleKey = keyof typeof CircleColors;

/** A circle's ring color (`color`) and its soft pill/background wash (`tint`). */
export type CircleColorSet = { readonly color: string; readonly tint: string };
/** Ring colors for the built-in circles — one concrete instance per named theme. */
export type CirclePalette = { readonly [K in BuiltinCircleKey]: CircleColorSet };

/** The set of selectable named circle palettes. */
export type CircleTheme = 'earthtone' | 'bright';

/**
 * "Earthtone" — the original warm editorial palette (cream + terracotta). Inner
 * leads with the terracotta accent and the rings cool gently toward sage/stone.
 */
export const EarthtoneCircleColors: CirclePalette = {
  new: { color: '#6E8FB0', tint: '#D8E2EC' },
  inner: { color: '#C0714B', tint: '#E7C9B6' },
  close: { color: '#C98E62', tint: '#EAD3BF' },
  friends: { color: '#A89373', tint: '#E2D6C2' },
  acquaintances: { color: '#9AA486', tint: '#DBDDC9' },
  network: { color: '#9C948A', tint: '#E3DDD2' },
};

/**
 * "Bright" — a bolder, higher-chroma palette that runs a warm→cool spectrum from
 * a red Inner out to a blue Network. Inner = red and Network = blue are fixed by
 * design; the middle rings step through orange / green / teal so every ring reads
 * distinctly and keeps strong contrast (saturated `color` on its pale `tint`).
 */
export const BrightCircleColors: CirclePalette = {
  new: { color: '#6E56C8', tint: '#E0D9F5' },
  inner: { color: '#E23B3B', tint: '#F8D9D9' },
  close: { color: '#E8842B', tint: '#FBE3CC' },
  friends: { color: '#3E9B54', tint: '#D4ECD6' },
  acquaintances: { color: '#1FA6A0', tint: '#CDECEA' },
  network: { color: '#2F6FE0', tint: '#D7E2F8' },
};

/** Resolve a named circle theme to its concrete ring palette. */
export function circlePaletteFor(theme: CircleTheme): CirclePalette {
  return theme === 'bright' ? BrightCircleColors : EarthtoneCircleColors;
}

/**
 * How strongly each ring of the concentric diagram (`CirclesDiagram`) reads.
 * The diagram always draws EVERY ring in its own circle color, so the gap
 * between the focused ring and the rest is the only thing keeping a
 * neighbouring circle's brand color (e.g. Inner's terracotta/red) from reading
 * as a stray colored arc behind another circle's header. Keep `inactive` deep
 * enough that it reads as structure rather than as an artifact.
 *
 * Read through `useRingEmphasis()` so it follows the resolved light/dark
 * palette — a recessive stroke needs slightly more opacity to stay perceptible
 * against a dark background than against a cream/white one.
 */
export type RingEmphasisLevel = { readonly opacity: number; readonly strokeWidth: number };
export type RingEmphasis = {
  /** The focused ring: full strength and visibly thicker than its neighbours. */
  readonly active: RingEmphasisLevel;
  /** Every other ring: present, but decisively recessive. */
  readonly inactive: RingEmphasisLevel;
  /** No focus at all (highlighting off, or a page with no ring of its own). */
  readonly uniform: RingEmphasisLevel;
  /**
   * The center "you" disc. Always fully lit — it is the diagram's anchor, not
   * one of the selectable rings, so it never dims with the active index.
   */
  readonly centerOpacity: number;
};

export const LightRingEmphasis: RingEmphasis = {
  active: { opacity: 1, strokeWidth: 2.8 },
  inactive: { opacity: 0.12, strokeWidth: 1 },
  uniform: { opacity: 0.55, strokeWidth: 1.4 },
  centerOpacity: 1,
};

export const DarkRingEmphasis: RingEmphasis = {
  active: { opacity: 1, strokeWidth: 2.8 },
  inactive: { opacity: 0.16, strokeWidth: 1 },
  uniform: { opacity: 0.55, strokeWidth: 1.4 },
  centerOpacity: 1,
};

/** Resolve the ring emphasis levels for the active appearance. */
export function ringEmphasisFor(dark: boolean): RingEmphasis {
  return dark ? DarkRingEmphasis : LightRingEmphasis;
}

/** The four curated circles drawn as rings (closest → outermost). Excludes Network. */
export const RING_KEYS = ['inner', 'close', 'friends', 'acquaintances'] as const satisfies readonly CircleKey[];

/** Every group including the unsorted Network inbox (closest → most distant). */
export const CIRCLE_KEYS = ['inner', 'close', 'friends', 'acquaintances', 'network'] as const satisfies readonly CircleKey[];

export const Fonts = {
  /** Newsreader serif — editorial headlines */
  serif: 'Newsreader_500Medium',
  serifItalic: 'Newsreader_500Medium_Italic',
  serifSemibold: 'Newsreader_600SemiBold',
  /** System sans for UI + body */
  sans: 'System',
} as const;

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
  xxxl: 40,
} as const;

export const Radius = {
  sm: 9,
  md: 11,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

/**
 * Light-mode "card lift" — the shared surface-on-background contrast treatment.
 *
 * In the light themes (Earthtone cream, Bright white) the near-white card
 * `surface` sits almost on top of the page `bg`, so a flat card blends into the
 * background. This lifts it with a stronger border (`borderStrong`) PLUS a soft
 * drop shadow so cards/surfaces separate cleanly. Dark mode keeps the flat look
 * (its surface/bg contrast is already clear and a shadow just reads as noise),
 * so every caller gates this behind `useIsDark()`, e.g. inside `makeStyles(c)`:
 *
 *   cardLight: lightCardLift(c),
 *   // …then, on the surface: style={[styles.card, !isDark && styles.cardLight]}
 *
 * Mirrors the treatment shipped for the Circles friend card so the Today,
 * Insights and Settings surfaces all match it. (Where a surface sits inside an
 * `overflow: 'hidden'` wrapper the soft shadow is clipped by that ancestor, so
 * the stronger border carries the contrast — still consistent with the token.)
 */
export function lightCardLift(c: Palette) {
  return {
    borderColor: c.borderStrong,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  };
}

/** Avatar tint set shape — a soft background `tint` with readable `ink`. */
export type AvatarTint = { readonly tint: string; readonly ink: string };

/** Earthtone avatar tints — warm, assigned deterministically per person. */
export const EarthtoneAvatarTints: readonly AvatarTint[] = [
  { tint: '#E7C9B6', ink: '#9A5733' },
  { tint: '#D9E0CB', ink: '#5C6B3E' },
  { tint: '#E3D5C2', ink: '#7A6647' },
  { tint: '#CFE0E2', ink: '#3F6166' },
  { tint: '#EAD3D3', ink: '#8A5151' },
  { tint: '#DED5E2', ink: '#675579' },
];

/** Bright avatar tints — crisper pastels to pair with the Bright/white theme. */
export const BrightAvatarTints: readonly AvatarTint[] = [
  { tint: '#DCE7FF', ink: '#2F5BC0' },
  { tint: '#FBD9D9', ink: '#C0392B' },
  { tint: '#FBE6CC', ink: '#B4620A' },
  { tint: '#D9F0DC', ink: '#2E7D46' },
  { tint: '#D2ECEA', ink: '#1B7F79' },
  { tint: '#E7DEF7', ink: '#5B44B0' },
];

/** Default (Earthtone) tints — kept as `AvatarTints` for non-theme-aware callers. */
export const AvatarTints = EarthtoneAvatarTints;

/** Avatar tints for the active named circle theme. */
export function avatarTintsFor(theme: CircleTheme): readonly AvatarTint[] {
  return theme === 'bright' ? BrightAvatarTints : EarthtoneAvatarTints;
}
