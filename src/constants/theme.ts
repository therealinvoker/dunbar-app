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
  border: 'rgba(255,255,255,0.1)',
  borderStrong: 'rgba(255,255,255,0.15)',
  white: '#FFFFFF',
} as const;

/** Shape shared by both palettes; consumers depend on this, not a concrete one. */
export type Palette = { readonly [K in keyof typeof LightColors]: string };

/**
 * Circle / ring identity colors (Inner -> Network). `label` is the full display
 * name; `shortLabel` is a compact form used in tight UI like segmented pickers.
 */
export const CircleColors = {
  inner: { key: 'inner', label: 'Inner', shortLabel: 'Inner', limit: 5, color: '#C0714B', tint: '#E7C9B6' },
  close: { key: 'close', label: 'Close', shortLabel: 'Close', limit: 15, color: '#C98E62', tint: '#EAD3BF' },
  friends: { key: 'friends', label: 'Friends', shortLabel: 'Friends', limit: 50, color: '#A89373', tint: '#E2D6C2' },
  acquaintances: { key: 'acquaintances', label: 'Acquaintances', shortLabel: 'Acquaintance', limit: 150, color: '#9AA486', tint: '#DBDDC9' },
  // The outermost holding group: everyone imported but not yet sorted into a
  // ring. Not drawn in the circles diagram — surfaced as a folder to triage.
  network: { key: 'network', label: 'Network', shortLabel: 'Network', limit: 1500, color: '#9C948A', tint: '#E3DDD2' },
} as const;

export type CircleKey = keyof typeof CircleColors;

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

/** Avatar tint palette — assigned deterministically per person */
export const AvatarTints = [
  { tint: '#E7C9B6', ink: '#9A5733' },
  { tint: '#D9E0CB', ink: '#5C6B3E' },
  { tint: '#E3D5C2', ink: '#7A6647' },
  { tint: '#CFE0E2', ink: '#3F6166' },
  { tint: '#EAD3D3', ink: '#8A5151' },
  { tint: '#DED5E2', ink: '#675579' },
] as const;
