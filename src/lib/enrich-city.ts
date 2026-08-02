/**
 * Choose the ONE concrete municipality the desktop Where rail should hand to a
 * LinkedIn geo search ("Find friends in this area on LinkedIn"). A LinkedIn geo
 * search needs a single real region, so this decouples the SEARCH TARGET from the
 * neutral DISPLAY label ("…this area") the CTA shows over a multi-city viewport.
 *
 * EVERY input here is a real CITY/MUNICIPALITY name, never a raw event/venue
 * string. That is deliberate and load-bearing: LinkedIn's geo resolver only
 * resolves real place names, so passing a meeting venue or street address (e.g.
 * "8999B Trudy's Landing") gets rejected — "could not resolve … to a geo URN". So
 * this helper NEVER accepts a raw search term or the selected event's location
 * STRING. Its inputs come from three place-name sources, all of which yield a city
 * NAME (never a street/venue): a COORDINATE reverse-geocoded to a municipality (a
 * viewport point or the focused event's pin), the plurality city of the friends
 * currently IN VIEW (`inViewCity`, from their geocoded/tagged home cities), and the
 * CITY COMPONENT parsed out of the focused event's structured address
 * (`focusedEventCity`, via {@link structuredAddressCity} — the venue/street line is
 * explicitly discarded). If nothing resolves to a municipality it returns
 * `undefined` and the caller prompts the user to pan/zoom to a city.
 *
 * The requirements from product, encoded here as a precedence:
 *
 *   1. Friends in THIS area → target the dominant city of the friends CURRENTLY IN
 *      VIEW (`inViewCity`). This is the strongest, cheapest, most on-point signal:
 *      the rail already knows which friends' homes fall in the viewport, so their
 *      plurality city IS "this area" — and it recovers the city even when the
 *      viewport center sits over water / an electoral area (the reported Vancouver
 *      bug: 223 in-view friends, dominantly Vancouver, but a waterfront center that
 *      reverse-geocodes to nothing).
 *   2. Zoomed IN on a single neighborhood/locality → target the PARENT CITY, not
 *      the neighborhood. The neighborhood→parent-city rollup already happens
 *      upstream: `reverse-geocode.ts` returns the municipality (adminLevel 7–8)
 *      for the viewport center as `focusedCity`, and `viewport-cities.ts` reports
 *      the same municipalities for the bounds. So a single in-view municipality —
 *      or the reverse-geocoded center city — is ALREADY the parent city.
 *   3. Zoomed OUT over many cities → target the LARGEST city in view (by
 *      population, else prominence — see `largest-city.ts`/`pickLargestCity`,
 *      surfaced here as `largestCity`).
 *   4. Bounds resolved NO municipality (electoral area / regional district, or a
 *      grid that missed a small town) → the focused event's structured CITY
 *      component (`focusedEventCity`), then `pinnedCity`: the enclosing town of the
 *      focused event's PIN, reverse-geocoded from its coordinate. Both are real
 *      place names (never the venue string), so the LinkedIn guard holds. This is
 *      what turns the "Whistler / Trudy's Landing" view (whose electoral-area
 *      viewport yields no city) into "Whistler" instead of the pill.
 *
 * Precedence:
 *   - a dominant in-view friends' city (`inViewCity`) → that city (leads always).
 *   - > 1 in-view municipality → `largestCity` (the biggest metro), else the first
 *     in-view city, else the focused-event city, then center, then pinned.
 *   - exactly 1 in-view municipality → that city (already the parent municipality).
 *   - none resolved from the bounds yet → the focused-event structured city, else
 *     the reverse-geocoded CENTER city (`focusedCity`), else `largestCity`, else the
 *     focused event's enclosing town (`pinnedCity`).
 *   - nothing resolves anywhere → `undefined` (the caller prompts; only when there
 *     is genuinely no populated place at any level, e.g. open ocean / world zoom).
 *
 * Pure and IO-free, so it stays unit-testable like the other `src/lib` helpers.
 */

export type EnrichCityInput = {
  /**
   * The dominant home CITY among the friends CURRENTLY IN VIEW (the plurality of
   * their geocoded/tagged home cities — see `friendsHere`/`dominantHomeCity`). The
   * strongest signal for "find friends in THIS area": it names the city the visible
   * friends actually live in, even when the viewport center reverse-geocodes to
   * nothing. Already a real city name (derived from friend home cities, never a
   * street/venue), so it can be searched on LinkedIn directly.
   */
  inViewCity?: string | null;
  /**
   * The CITY COMPONENT parsed from the focused event's STRUCTURED address (via
   * {@link structuredAddressCity}) — e.g. "Vancouver" out of "Vogue Theatre, 918
   * Granville St, Vancouver, BC V6Z 1L2, Canada". The parser discards the
   * venue/street line and returns ONLY the city, so this is never the raw venue
   * string. Used as a fallback when the bounds named no municipality.
   */
  focusedEventCity?: string | null;
  /** Distinct municipalities the viewport currently spans (from `useViewportCities`). */
  viewportCities: readonly string[];
  /** The largest in-view municipality (from `useLargestCity`), when ranked. */
  largestCity?: string | null;
  /** The reverse-geocoded center municipality (parent city of a zoomed-in neighborhood). */
  focusedCity?: string | null;
  /**
   * The enclosing town of the focused event's PIN, reverse-geocoded from its
   * coordinate (NOT the raw venue string). Last-resort fallback so a viewport that
   * resolved no municipality (electoral area, or a grid that missed a small town)
   * still targets the town the event sits in — e.g. Whistler — instead of the pill.
   */
  pinnedCity?: string | null;
};

/** The first non-blank, trimmed string in `values`, or undefined when none qualify. */
function firstNonBlank(values: readonly (string | null | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * Resolve the representative city to enrich on LinkedIn from the current signals —
 * the dominant in-view friends' city, the viewport municipalities, and the focused
 * event's structured-address city (never a raw venue/event term — see the module
 * header for why). Returns undefined when nothing resolves to a municipality, so
 * the caller can prompt instead of sending an unresolvable place to LinkedIn.
 */
export function resolveEnrichCity(input: EnrichCityInput): string | undefined {
  const { inViewCity, focusedEventCity, viewportCities, largestCity, focusedCity, pinnedCity } =
    input;
  const cities = viewportCities.filter((name) => name && name.trim());

  // 1. Where the visible friends actually live. This LEADS every viewport signal:
  // the rail already resolved which friends' homes fall in the bounds, so their
  // plurality city IS "this area" — and it recovers the city when the viewport
  // center sits over water / an electoral area (the reported Vancouver bug). It is
  // a real city name (from friend home cities), never a street/venue.
  const inView = firstNonBlank([inViewCity]);
  if (inView) return inView;

  // 2. Multi-city viewport: target the biggest metro, never whichever small town
  // sat under the center. `largestCity` already ranks by population/prominence.
  if (cities.length > 1) {
    return firstNonBlank([largestCity, ...cities, focusedEventCity, focusedCity, pinnedCity]);
  }

  // 3. Exactly one in-view municipality — already the parent city of any zoomed-in
  // neighborhood (the rollup happens in reverse-geocode / viewport-cities).
  if (cities.length === 1) {
    return firstNonBlank([cities[0], largestCity, focusedEventCity, focusedCity, pinnedCity]);
  }

  // 4. Bounds resolved to NO municipality (electoral area / regional district, or a
  // grid that missed a small town): fall back to the focused event's structured
  // CITY component, then the reverse-geocoded center city, then the ranked largest,
  // then the focused event's enclosing town (`pinnedCity`) so a real place still
  // gets searched. All are real place names — never a raw venue string — so
  // `undefined` (→ the caller prompts) happens only when there is genuinely no
  // populated place anywhere.
  return firstNonBlank([focusedEventCity, focusedCity, largestCity, pinnedCity]);
}

/**
 * A postal-code-ish token that marks the "region + postal" component of a
 * structured address, e.g. the "V6Z"/"1L2" in "BC V6Z 1L2" or the "94103" in
 * "CA 94103". Matches a Canadian FSA (letter-digit-letter), a Canadian LDU
 * (digit-letter-digit), or a US ZIP (5 digits, optional +4). Used only to LOCATE
 * the city component (the one just before it), never sent anywhere.
 */
const POSTAL_TOKEN_RE = /^(?:[A-Za-z]\d[A-Za-z]|\d[A-Za-z]\d|\d{5}(?:-\d{4})?)$/;

/**
 * Regional/administrative AGGREGATES and unincorporated electoral areas — not a
 * recognizable municipality (mirrors `reverse-geocode.ts`'s `REGION_NAME_RE`).
 * Such a component is never treated as the city, so the parser resolves to no city
 * rather than surfacing a region/electoral name.
 */
const AGGREGATE_NAME_RE =
  /Regional District|Metropolitan|Metro .*District|County|Census|Regional Municipality|District Municipality|Electoral Area|Unincorporated|\bArea [A-Z]\b/i;

/** True when a whitespace-delimited component carries a postal-code-like token. */
function hasPostalToken(component: string): boolean {
  return component.split(/\s+/).filter(Boolean).some((token) => POSTAL_TOKEN_RE.test(token));
}

/**
 * A component is CITY-LIKE when it names a plain place: non-blank, contains no
 * digit (so a street number "918 Granville St" or a bare postal code is rejected),
 * and isn't a regional/electoral aggregate. This is what keeps a venue/street line
 * from ever masquerading as the city.
 */
function isCityLikeComponent(component: string): boolean {
  const trimmed = component.trim();
  if (!trimmed) return false;
  if (/\d/.test(trimmed)) return false;
  if (AGGREGATE_NAME_RE.test(trimmed)) return false;
  return true;
}

/**
 * Parse the CITY out of a focused event's STRUCTURED address, or `undefined` when
 * it can't be identified confidently. This exists because the desktop web
 * reverse-geocoder can miss the city (a waterfront viewport center over open
 * water, an electoral-area center), while the event's own address often names the
 * city explicitly — e.g. "Vogue Theatre, 918 Granville St, Vancouver, BC V6Z 1L2,
 * Canada" clearly says "Vancouver".
 *
 * WHY IT'S SAFE (never leaks a venue/street — the load-bearing guarantee): we do
 * NOT guess. We locate the "region + postal" component (the one carrying a
 * postal-code-like token, e.g. "BC V6Z 1L2") and return the nearest CITY-LIKE
 * component BEFORE it — one with no digit and not a regional aggregate. So the
 * venue ("Vogue Theatre") and the street ("918 Granville St") are structurally
 * skipped, and a raw venue can never be returned. When there's no postal-bearing
 * component (an unstructured one-liner, a bare venue, "Vancouver, BC" with no
 * postal) we return `undefined` and let the friends/viewport signals decide — a
 * miss, never a wrong guess. Pure and IO-free.
 */
export function structuredAddressCity(location: string | null | undefined): string | undefined {
  const raw = (location ?? '').trim();
  if (!raw) return undefined;
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return undefined;
  // The city is the component immediately before "region + postal" — walk back
  // from there past any street/aggregate component to the first city-like one.
  const postalIdx = parts.findIndex(hasPostalToken);
  if (postalIdx <= 0) return undefined;
  for (let i = postalIdx - 1; i >= 0; i -= 1) {
    if (isCityLikeComponent(parts[i])) return parts[i];
  }
  return undefined;
}
