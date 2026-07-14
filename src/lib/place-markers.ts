/**
 * Pure helpers for the Where map: turning distinct located places plus their
 * cached geocode results into (a) the queue of places still needing geocoding
 * and (b) the map markers to drop, and (c) a camera target that frames them.
 * Framework-agnostic and side-effect-free — no expo-location, no database.
 */

import { decodeHtmlEntities } from './html-entities';

/** A cached geocode entry, mirroring `PlaceCoordRow` so no mapping is needed. */
export type CachedPlaceCoord = {
  location: string;
  lat: number | null;
  lng: number | null;
  status: 'ok' | 'failed';
  /** epoch ms the geocode attempt resolved */
  geocodedAt: number;
};

/** A place resolved to coordinates — one map pin. */
export type PlaceMarker = {
  location: string;
  lat: number;
  lng: number;
  /** Tint applied to the pin; the focused pin uses the accent, others a muted hue. */
  color?: string;
  /** True for the currently-focused meet-up's pin (highlighted + drawn on top). */
  focused?: boolean;
};

/** Focus + tint inputs threaded through to color and order the pins. */
export type PlaceMarkerFocus = {
  focusedPlace?: string;
  focusedColor?: string;
  mutedColor?: string;
};

/** Where the map camera should sit to frame a set of markers. */
export type MapCamera = {
  latitude: number;
  longitude: number;
  /** expo-maps zoom level (higher = closer) */
  zoom: number;
};

/** Default window before a `failed` geocode is worth retrying (7 days). */
export const RETRY_FAILED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Placeholder / non-location tokens (normalized: lowercased, dots + spaces
 * stripped) that must never be geocoded or pinned — e.g. "TBD", "T.B.D.", "TBA",
 * "N/A", "unknown", "-". A meet-up with one of these still shows in the timeline,
 * it just has no map pin and the camera won't jump to it.
 */
const PLACEHOLDER_LOCATIONS = new Set(['tbd', 'tba', 'na', 'n/a', 'unknown', '-']);

/** Coordinates within this many degrees of 0,0 are treated as the Null Island bug. */
const NULL_ISLAND_EPS = 1e-4;

/**
 * Canonical comparison key for a place string: HTML-decoded, whitespace-collapsed,
 * trimmed, and lowercased. Used to match a marker-click payload against the place
 * we programmatically selected, so the comparison is immune to entity-encoding,
 * casing, and whitespace differences between the two sources.
 */
export function normalizePlaceKey(location: string | null | undefined): string {
  if (!location) return '';
  return decodeHtmlEntities(location).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when a location string is a placeholder / "no real place" value: blank,
 * whitespace-only, or a known token (TBD/TBA/N/A/unknown/-). Such values must not
 * be geocoded and must not produce a marker.
 */
export function isPlaceholderLocation(location: string | null | undefined): boolean {
  if (!location) return true;
  const normalized = location.trim().toLowerCase();
  if (normalized === '') return true;
  const compact = normalized.replace(/[.\s]/g, '');
  if (compact === '') return true;
  return PLACEHOLDER_LOCATIONS.has(compact) || PLACEHOLDER_LOCATIONS.has(normalized);
}

/**
 * Conferencing DOMAINS — unambiguous host tokens (they contain a dot / product
 * host), so they're safe to match anywhere in the (decoded) location text.
 */
const VIRTUAL_DOMAINS = [
  'zoom.us',
  'meet.google.com',
  'teams.microsoft',
  'teams.live.com',
  'webex.com',
  'gotomeeting.com',
  'gotomeet.me',
  'bluejeans.com',
  'whereby.com',
  'meet.jit.si',
  'chime.aws',
  'skype.com',
];

/**
 * Multi-word conferencing / "not a physical place" PHRASES. Specific enough that
 * finding them anywhere in the text reliably means a virtual meeting (they won't
 * appear inside a real street or venue name).
 */
const VIRTUAL_PHRASES = [
  'google meet',
  'microsoft teams',
  'teams meeting',
  'video call',
  'video conference',
  'conference call',
  'dial-in',
  'dial in',
  'call-in',
  'webinar',
];

/**
 * Generic single-word labels / product names that mark a virtual meeting ONLY
 * when they make up essentially the WHOLE location (e.g. "Online", "Zoom",
 * "Remote"). We deliberately do NOT substring-match these: a real address that
 * merely contains such a word (e.g. "Remote Coffee, 12 Main St", a venue named
 * "Zoom Room") must keep its pin. Compared against the letters-only compaction
 * of the location, so "Dial-in" / "video-call" style single tokens still match.
 */
const VIRTUAL_WHOLE_WORDS = new Set([
  'online',
  'virtual',
  'remote',
  'phone',
  'dialin',
  'videocall',
  'webinar',
  'zoom',
  'webex',
  'skype',
  'hangouts',
  'gotomeeting',
  'bluejeans',
  'whereby',
  'meet',
  'teams',
]);

/** True when the string is essentially a phone / dial-in number (no letters, ≥7 digits). */
function isPhoneNumberLike(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return false;
  // Only phone punctuation may remain once digits are removed — no letters/words.
  return raw.replace(/[\d\s()+.\-]/g, '') === '';
}

/**
 * True when a location denotes a VIRTUAL meeting rather than a physical place —
 * a Zoom/Meet/Teams/etc. link, a bare URL/domain, a generic "online/virtual/
 * remote" label, or a pure phone/dial-in number. Such values must never be sent
 * to the geocoder (an arbitrary string can resolve to a bogus physical hit, e.g.
 * a Zoom URL landing in "Detroit, MI") and must never produce a map pin.
 *
 * Matching is deliberately conservative for GENERIC words: a real address that
 * merely contains "phone"/"remote"/"meet"/etc. stays geocodable (and thus can
 * still be the focused RED pin) — only URLs, conferencing domains, specific
 * phrases, phone numbers, or a whole-location generic label count as virtual.
 */
export function isVirtualLocation(location: string | null | undefined): boolean {
  if (!location) return false;
  const raw = decodeHtmlEntities(location).trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  // Any explicit URL, `www.` host, or `domain.tld/path` token.
  if (/https?:\/\//i.test(lower)) return true;
  if (/\bwww\.[a-z0-9-]+\.[a-z]{2,}/i.test(lower)) return true;
  if (/[a-z0-9-]+\.[a-z]{2,}\/\S*/i.test(lower)) return true;
  // Unambiguous conferencing domains + multi-word phrases can match anywhere.
  if (VIRTUAL_DOMAINS.some((d) => lower.includes(d))) return true;
  if (VIRTUAL_PHRASES.some((p) => lower.includes(p))) return true;
  // Pure phone / dial-in number.
  if (isPhoneNumberLike(raw)) return true;
  // Generic single-word labels only when they ARE the whole location.
  const compact = lower.replace(/[^a-z]/g, '');
  if (VIRTUAL_WHOLE_WORDS.has(compact)) return true;
  return false;
}

/**
 * True when a location is a real, geocodable physical place — i.e. neither a
 * placeholder (TBD/N/A/blank) nor a virtual-meeting location (URL/Zoom/online/
 * phone). This is the single gate used everywhere geocoding, marker building, and
 * camera decisions are made, so all three stay consistent.
 */
export function isGeocodableLocation(location: string | null | undefined): boolean {
  return !isPlaceholderLocation(location) && !isVirtualLocation(location);
}

/**
 * True when a coordinate pair is safe to pin/follow: both finite numbers and not
 * effectively (0, 0). Guards against geocoders that resolve an unknown place to
 * Null Island and against already-cached bad (0,0) rows in `place_coords`.
 */
export function isUsableCoord(
  lat: number | null | undefined,
  lng: number | null | undefined,
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(Math.abs(lat) < NULL_ISLAND_EPS && Math.abs(lng) < NULL_ISLAND_EPS)
  );
}

/** City-ish zoom for an initial camera centered on a single place. */
export const INITIAL_PLACE_ZOOM = 12;

/** zIndex for the focused pin on Google Maps (Android) so it always draws above the rest. */
export const FOCUSED_MARKER_ZINDEX = 1000;

/**
 * Max degrees two coordinates may differ and still be treated as "the same spot"
 * (~11 m at the equator). Used to drop a muted base pin that sits directly on the
 * focused pin so it can't paint over the red focused annotation in dense clusters.
 */
export const COINCIDENT_COORD_EPSILON = 1e-4;

function sameSpot(
  a: Pick<PlaceMarker, 'lat' | 'lng'>,
  b: Pick<PlaceMarker, 'lat' | 'lng'>,
): boolean {
  return (
    Math.abs(a.lat - b.lat) <= COINCIDENT_COORD_EPSILON &&
    Math.abs(a.lng - b.lng) <= COINCIDENT_COORD_EPSILON
  );
}

/**
 * Split markers into the focused pin(s) and the rest, preserving order within each
 * group. Apple Maps exposes no per-marker z-order prop, so the focused pin is
 * rendered in a SEPARATE `annotations` layer. SwiftUI composites that layer above
 * the `markers` layer, but MapKit still reorders/declutters OVERLAPPING views by
 * its own heuristics (selection/priority/latitude), so a muted base pin sitting on
 * the SAME spot as the focused pin can paint over the red annotation. To guarantee
 * the focused spot is occupied only by the red pin, any base marker that shares the
 * focused marker's normalized place OR coordinate (within `COINCIDENT_COORD_EPSILON`)
 * is dropped from the base layer while focused. Those meet-ups still appear in the
 * timeline/card — only their redundant muted pin at the focused spot is hidden.
 * Android keeps a single markers layer and lifts the focused pin via `FOCUSED_MARKER_ZINDEX`.
 */
export function partitionFocusedMarkers(markers: readonly PlaceMarker[]): {
  base: PlaceMarker[];
  focused: PlaceMarker[];
} {
  const focused: PlaceMarker[] = [];
  for (const m of markers) {
    if (m.focused) focused.push(m);
  }
  const focusedKeys = new Set(focused.map((m) => normalizePlaceKey(m.location)));

  const base: PlaceMarker[] = [];
  for (const m of markers) {
    if (m.focused) continue;
    // Hide a muted pin that coincides with the focused pin so only the red one shows there.
    if (focusedKeys.has(normalizePlaceKey(m.location))) continue;
    if (focused.some((f) => sameSpot(m, f))) continue;
    base.push(m);
  }
  return { base, focused };
}

/**
 * Neutral fallback camera used ONLY when no meet-up has usable coordinates yet
 * (e.g. first paint before geocoding resolves). Roughly the continental-US
 * centroid at a wide zoom — a sane, deterministic, non-(0,0) default. The camera
 * re-centers on the most-common place as soon as markers geocode. Never Null Island.
 */
export const DEFAULT_CAMERA: MapCamera = { latitude: 39.5, longitude: -98.35, zoom: 3 };

function cacheByLocation(cached: readonly CachedPlaceCoord[]): Map<string, CachedPlaceCoord> {
  const map = new Map<string, CachedPlaceCoord>();
  for (const c of cached) map.set(c.location, c);
  return map;
}

/**
 * The distinct located places that still need geocoding: never-seen places, plus
 * `failed` places whose last attempt is older than `retryFailedAfterMs`. Places
 * already cached `ok`, or recently `failed`, are skipped. Input order is
 * preserved and duplicates are collapsed, so the caller can geocode each once.
 */
export function placesNeedingGeocode(
  places: readonly string[],
  cached: readonly CachedPlaceCoord[],
  opts?: { now?: number; retryFailedAfterMs?: number },
): string[] {
  const now = opts?.now ?? Date.now();
  const retryAfter = opts?.retryFailedAfterMs ?? RETRY_FAILED_AFTER_MS;
  const byLocation = cacheByLocation(cached);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const place of places) {
    if (seen.has(place)) continue;
    seen.add(place);
    // Never send placeholder (TBD, N/A, …) or virtual (Zoom/URL/online/phone)
    // strings to the geocoder — they resolve to bogus physical hits.
    if (!isGeocodableLocation(place)) continue;
    const entry = byLocation.get(place);
    if (!entry) {
      out.push(place);
    } else if (entry.status === 'failed' && now - entry.geocodedAt >= retryAfter) {
      out.push(place);
    }
  }
  return out;
}

/**
 * Map markers for the located places that have usable coordinates (`ok` cache
 * rows with finite lat/lng). Places that failed or aren't geocoded yet get no
 * pin — they still appear in the place filter/timeline. Markers follow the order
 * of `places`, and stale cache rows for places no longer present are ignored.
 *
 * When `focus` is supplied, each pin is tinted (`focusedColor` for the focused
 * place, `mutedColor` otherwise) and the focused pin is moved to the end so it
 * draws on top of the rest where the map has no explicit z-order.
 */
export function buildPlaceMarkers(
  places: readonly string[],
  cached: readonly CachedPlaceCoord[],
  focus?: PlaceMarkerFocus,
): PlaceMarker[] {
  const byLocation = cacheByLocation(cached);
  const out: PlaceMarker[] = [];
  const seen = new Set<string>();
  for (const place of places) {
    if (seen.has(place)) continue;
    seen.add(place);
    // Placeholder and virtual (Zoom/URL/online/phone) strings never get a pin —
    // this also neutralizes any already-cached bogus coord for such a place.
    if (!isGeocodableLocation(place)) continue;
    const entry = byLocation.get(place);
    if (
      entry &&
      entry.status === 'ok' &&
      typeof entry.lat === 'number' &&
      typeof entry.lng === 'number' &&
      // Reject non-finite and Null-Island (0,0) coords, including bad cached rows.
      isUsableCoord(entry.lat, entry.lng)
    ) {
      const marker: PlaceMarker = { location: place, lat: entry.lat, lng: entry.lng };
      if (focus) {
        const isFocused = focus.focusedPlace === place;
        marker.focused = isFocused;
        const color = isFocused ? focus.focusedColor : focus.mutedColor;
        if (color) marker.color = color;
      }
      out.push(marker);
    }
  }
  if (focus?.focusedPlace) {
    out.sort((a, b) => Number(a.focused ?? false) - Number(b.focused ?? false));
  }
  return out;
}

/**
 * The initial map camera, centered on the user's most-common meet-up place so the
 * map opens somewhere meaningful instead of Null Island. Fallback chain (never
 * yields (0,0)):
 *   1. `preferredPlace` (e.g. the most-frequent located place) if it has a
 *      geocoded marker with usable coords.
 *   2. Otherwise the first marker with usable coords (markers are already
 *      usable-filtered, so this is markers[0] when any exist).
 *   3. Otherwise `DEFAULT_CAMERA` — a neutral, non-(0,0) region for the brief
 *      window before any geocode resolves.
 * Matching is normalized (decode/case/whitespace) so `preferredPlace` lines up
 * with its marker regardless of source formatting.
 */
export function initialCameraTarget(
  preferredPlace: string | null | undefined,
  markers: readonly PlaceMarker[],
): MapCamera {
  if (preferredPlace) {
    const key = normalizePlaceKey(preferredPlace);
    const match = markers.find(
      (m) => normalizePlaceKey(m.location) === key && isUsableCoord(m.lat, m.lng),
    );
    if (match) return { latitude: match.lat, longitude: match.lng, zoom: INITIAL_PLACE_ZOOM };
  }

  const firstUsable = markers.find((m) => isUsableCoord(m.lat, m.lng));
  if (firstUsable) {
    return { latitude: firstUsable.lat, longitude: firstUsable.lng, zoom: INITIAL_PLACE_ZOOM };
  }

  return DEFAULT_CAMERA;
}

/** How many nearby located pins to frame when the focused meet-up has no place. */
export const NO_LOCATION_FRAME_COUNT = 3;
/** Don't zoom out past this (keeps the map from flying to a whole-world view). */
const MIN_FRAME_ZOOM = 2;
/** Extra zoom-out step so framed pins have breathing room from the edges. */
const FRAME_ZOOM_PADDING = 1;

/** Squared distance with a cos(lat) correction on longitude — good enough for ranking. */
function distanceSquared(
  m: Pick<PlaceMarker, 'lat' | 'lng'>,
  ref: { latitude: number; longitude: number },
): number {
  const cosLat = Math.cos((ref.latitude * Math.PI) / 180);
  const dLat = m.lat - ref.latitude;
  const dLng = (m.lng - ref.longitude) * cosLat;
  return dLat * dLat + dLng * dLng;
}

/** Pick an expo-maps zoom that frames a lat/lng span, padded and clamped. */
function zoomForSpan(latSpan: number, lngSpan: number): number {
  const span = Math.max(latSpan, lngSpan);
  if (!(span > 0)) return INITIAL_PLACE_ZOOM;
  const raw = Math.log2(360 / span) - FRAME_ZOOM_PADDING;
  if (!Number.isFinite(raw)) return INITIAL_PLACE_ZOOM;
  return Math.max(MIN_FRAME_ZOOM, Math.min(INITIAL_PLACE_ZOOM, Math.round(raw)));
}

/**
 * A camera that frames roughly the `count` located pins NEAREST to `origin` — used
 * when the focused meet-up has no usable location, so the map zooms out to show
 * nearby context instead of sitting still. Returns `undefined` when no usable
 * markers exist (caller keeps its current/neutral camera — never Null Island).
 * Fewer than `count` usable pins simply frames whatever exists (1–2).
 */
export function nearestMarkersRegion(
  markers: readonly PlaceMarker[],
  origin: { latitude: number; longitude: number } | null | undefined,
  count: number = NO_LOCATION_FRAME_COUNT,
): MapCamera | undefined {
  const usable = markers.filter((m) => isUsableCoord(m.lat, m.lng));
  if (usable.length === 0) return undefined;

  const ref = origin ?? { latitude: usable[0].lat, longitude: usable[0].lng };
  const nearest = [...usable]
    .sort((a, b) => distanceSquared(a, ref) - distanceSquared(b, ref))
    .slice(0, Math.max(1, count));

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const m of nearest) {
    if (m.lat < minLat) minLat = m.lat;
    if (m.lat > maxLat) maxLat = m.lat;
    if (m.lng < minLng) minLng = m.lng;
    if (m.lng > maxLng) maxLng = m.lng;
  }

  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    zoom: zoomForSpan(maxLat - minLat, maxLng - minLng),
  };
}
