/**
 * Typed, safe wrappers around the desktop shell's LinkedIn geo-enrichment
 * channels (Workstream B). The Electron shell installs two async functions on the
 * app <webview>'s `window` (see dunbar-desktop) — this module is the app-side
 * client for them:
 *
 *   window.__dunbarLinkedinAuthOpen()          → { ok, authenticated? }
 *   window.__dunbarLinkedinGeoSearch(place)    → GeoSearch summary | { error }
 *
 * Everything here is guarded by {@link isDesktopShell}: off-desktop (native /
 * standalone web) the channels don't exist, so each wrapper is an honest no-op
 * that resolves to a "not available" result. The wrappers NEVER throw and NEVER
 * reject — a missing channel, a thrown channel, or a `{ error }` payload all
 * collapse into a structured `ok:false` result the rail can render as honest copy.
 *
 * The desktop side writes the `source:'location'` tags DIRECTLY into the shared
 * DB (deterministic id, INSERT OR IGNORE) — this bridge only kicks off the search
 * and reports the summary; the caller refreshes the rail (a store `bumpVersion()`)
 * once it resolves.
 */
import { isDesktopShell } from '@/lib/desktop-shell';

/** The summary the desktop returns for a completed (or short-circuited) geo search. */
export type GeoSearchSummary = {
  /** the place name the desktop actually searched (its resolved term) */
  searched: string;
  /** LinkedIn geo URN the place resolved to, when resolution succeeded */
  geoUrn?: string | null;
  /** how the place was resolved (e.g. typeahead) — diagnostic */
  resolvedVia?: string | null;
  /** connections scraped from the geo-filtered search */
  scraped?: number;
  /** scraped connections matched to existing people */
  matched?: number;
  /** people newly stamped with a `source:'location'` tag */
  enriched?: number;
  /** matches skipped (already tagged, etc.) */
  skipped?: number;
  /** the plan/tier the run executed under — diagnostic */
  plan?: string | null;
  /** true when the run stopped because the user isn't signed in to LinkedIn */
  needsAuth?: boolean;
  /** true when the user dismissed / canceled the run */
  canceled?: boolean;
};

/**
 * The normalized result of {@link linkedinGeoSearch}. `ok:true` carries the
 * desktop summary; `ok:false` carries a human-readable `error` (and preserves
 * `needsAuth` / `canceled` when the desktop reported them alongside an error).
 */
export type GeoSearchResult =
  | ({ ok: true } & GeoSearchSummary)
  | { ok: false; searched: string; error: string; needsAuth?: boolean; canceled?: boolean };

/** The result of opening the LinkedIn auth flow on the desktop. */
export type LinkedinAuthResult = { ok: boolean; authenticated?: boolean };

type LinkedinChannels = {
  __dunbarLinkedinAuthOpen?: () => Promise<{ ok?: boolean; authenticated?: boolean }>;
  __dunbarLinkedinGeoSearch?: (
    placeName: string,
  ) => Promise<(Partial<GeoSearchSummary> & { error?: string }) | null | undefined>;
};

/** The desktop-installed channels on `window`, or `undefined` off-desktop. */
function channels(): LinkedinChannels | undefined {
  if (!isDesktopShell() || typeof window === 'undefined') return undefined;
  return window as unknown as LinkedinChannels;
}

/**
 * Open the desktop's LinkedIn auth flow (a no-op that resolves `{ ok:false }`
 * off-desktop or when the channel is missing/throws). When already signed in the
 * shell resolves immediately without popping a window, so it's safe to call
 * before every enrichment.
 */
export async function linkedinAuthOpen(): Promise<LinkedinAuthResult> {
  const fn = channels()?.__dunbarLinkedinAuthOpen;
  if (!fn) return { ok: false };
  try {
    const res = await fn();
    return { ok: !!res?.ok, authenticated: res?.authenticated };
  } catch {
    return { ok: false };
  }
}

/**
 * Run a LinkedIn geo-filtered enrichment for `placeName` via the desktop shell.
 * Resolves to a structured {@link GeoSearchResult} — never throws. Off-desktop, a
 * missing channel, a blank place, a thrown channel, or a `{ error }` payload all
 * yield `ok:false` with honest copy the caller can surface.
 */
export async function linkedinGeoSearch(placeName: string): Promise<GeoSearchResult> {
  const searched = (placeName ?? '').trim();
  const fn = channels()?.__dunbarLinkedinGeoSearch;
  if (!fn) return { ok: false, searched, error: 'LinkedIn enrichment is only available on desktop.' };
  if (!searched) return { ok: false, searched, error: 'No place to search.' };
  try {
    const res = await fn(searched);
    if (!res || typeof res !== 'object') {
      return { ok: false, searched, error: 'No result from LinkedIn.' };
    }
    if (typeof res.error === 'string' && res.error) {
      return {
        ok: false,
        searched: res.searched ?? searched,
        error: res.error,
        needsAuth: res.needsAuth,
        canceled: res.canceled,
      };
    }
    return {
      ok: true,
      searched: res.searched ?? searched,
      geoUrn: res.geoUrn ?? null,
      resolvedVia: res.resolvedVia ?? null,
      scraped: res.scraped,
      matched: res.matched,
      enriched: res.enriched,
      skipped: res.skipped,
      plan: res.plan ?? null,
      needsAuth: res.needsAuth,
      canceled: res.canceled,
    };
  } catch (err) {
    return { ok: false, searched, error: err instanceof Error ? err.message : String(err) };
  }
}
