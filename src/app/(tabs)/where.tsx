import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  InteractionManager,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line } from 'react-native-svg';

import { Avatar } from '@/components/Avatar';
import { CalendarReauthBanner } from '@/components/CalendarReauthBanner';
import { Card } from '@/components/Card';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { DeferredWhereMap } from '@/components/WhereMap/DeferredWhereMap';
import { isWhereMapAvailable, whereMapWrapStyle } from '@/components/WhereMap/WhereMap';
import { WhereSliderHint } from '@/components/WhereSliderHint';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  addLocationTagToPeople,
  CAL_CONNECTED_SETTING_KEY,
  getSettingSync,
  groupPeopleAs,
  removeLocationTagFromPeople,
  removePersonFromGroupCircle,
  setSetting,
} from '@/data/repository';
import { bumpVersion } from '@/data/store';
import { triggerGoogleCalendarSync } from '@/lib/calendar-google-sync';
import {
  useCalendarMeetupsWithStatus,
  usePeopleAddedLocations,
  usePlaceCoords,
  useSetting,
} from '@/hooks/use-dunbar-data';
import { useFocusedCity } from '@/hooks/use-focused-city';
import { useFriendsHere } from '@/hooks/use-friends-here';
import { useLargestCity } from '@/hooks/use-largest-city';
import { useViewportCities } from '@/hooks/use-viewport-cities';
import { useWhereLocationHint } from '@/hooks/use-where-location-hint';
import { showSuccessToast, showErrorToast, showInfoPill } from '@/hooks/use-success-toast';
import { showUndoToast } from '@/hooks/use-undo-toast';
import { useCircleColors, useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { INNER_CIRCLE_KEY, withAlpha } from '@/lib/circles';
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { desktopRailInset, isDesktopShell } from '@/lib/desktop-shell';
import { resolveEnrichCity, structuredAddressCity } from '@/lib/enrich-city';
import { pointInBounds } from '@/lib/friends-here';
import { geocodeQuery, requestGeocode } from '@/lib/geocode-places';
import { linkedinAuthOpen, linkedinGeoSearch } from '@/lib/linkedin-geo-bridge';
import {
  buildPlaceMarkers,
  initialCameraTarget,
  isUsableCoord,
  type MapViewport,
  type PlaceMarker,
} from '@/lib/place-markers';
import {
  readCardCollapsed,
  readCardCollapsedSync,
  type SyncCardStore,
  writeCardCollapsed,
  writeCardCollapsedSync,
} from '@/lib/where-card-memory';
import {
  locationResultsSummary,
  locationSearchResults,
  type LocationSearchResult,
} from '@/lib/where-location-search';
import {
  filterMeetups,
  focusIndexForPlace,
  formatMeetupSliderDate,
  locatedPlaces,
  moreAttendeesLabel,
  mostFrequentLocatedPlace,
  placeLabel,
  whereEmptyState,
} from '@/lib/where-timeline';
import {
  shouldShowWhereSliderHint,
  WHERE_SLIDER_HINT_FLAG_KEY,
} from '@/lib/where-slider-hint';
import type { WhereLocationHint } from '@/lib/added-location';
import { IN_THIS_AREA_LABEL } from '@/lib/viewport-cities';
// TEMPORARY (cold-start / bottom-nav diagnostic): log this tab's first commit +
// the span since the last tab press. No-op when `UNDO_DEBUG` is off.
import { noteScreenMount, notePerfSincePressOnce } from '@/lib/undo-debug';

/**
 * Zoom for the DEFAULT resting view — the map's first-load / re-mount camera when
 * nothing is selected or searched. Deliberately wider than the fly-to zooms below
 * so the opening view is a metro-area / multi-city overview (`initialCameraTarget`
 * centers on the most-common meet-up place), not a street-level close-up. Lower =
 * more zoomed out. This does NOT affect the fly-to-a-place zooms
 * (`SELECTED_PLACE_ZOOM` / `SEARCHED_PLACE_ZOOM`), which still frame a picked place
 * tightly.
 */
const DEFAULT_RESTING_ZOOM = 9;
/** Zoom used when the camera follows the focused meet-up's place. */
const SELECTED_PLACE_ZOOM = 15;
/** City-ish zoom used when panning to a free-text PLACE search (e.g. "Cannes")
 * that isn't one of the existing meet-up pins — closer than a country, wide
 * enough to frame a town/neighborhood the user searched. */
const SEARCHED_PLACE_ZOOM = 11;
/**
 * Debounce (ms) before a live query with NO local text/place matches is
 * forward-geocoded and flown to. This is what makes typing "calgary" recenter
 * the map WITHOUT pressing Enter — long enough to skip intermediate keystrokes
 * ("c", "ca", …) but short enough to feel immediate once typing settles.
 */
const SEARCH_AUTOFLY_DEBOUNCE_MS = 600;
/** Horizontal inset so edge nodes and the thumb never clip the track bounds. */
const TRACK_INSET = 18;
/** Width used to center the thumb date label under the scrubber thumb. */
const THUMB_LABEL_WIDTH = 108;
/**
 * Max width (px) for the inline event-detail card. Long meet-up titles are
 * sometimes full URLs (e.g. a Zoom join link); without a cap the unbroken URL
 * would stretch the detail surface across the whole corridor between the desktop
 * rails, so the card is width-bounded and the title WRAPS inside it. Phones are
 * narrower than this, so the cap is effectively desktop-only — on mobile the
 * (already full-bleed) card stays as before.
 */
const EVENT_DETAIL_MAX_WIDTH = 640;
/**
 * First-run default for the inline event-detail card when NOTHING is remembered:
 * MINIMIZED (collapsed) on mobile — the requested "minimized by default" — and
 * EXPANDED on the desktop/web build, which has the room to show the full digest.
 * A saved preference always wins over this on both platforms. Evaluated at
 * render/read time (not module load) so it tracks the active platform.
 */
function cardDefaultCollapsed(): boolean {
  return Platform.OS !== 'web';
}

/**
 * The desktop/web synchronous KV store for the card preference. Native persists to
 * `AsyncStorage` (async); the desktop/web build reads/writes `window.localStorage`
 * SYNCHRONOUSLY so the state initializer can seed the remembered value before the
 * first paint (no flash of the wrong state). See `@/lib/where-card-memory` for why
 * this is a DEVICE-LOCAL store and never the synced `settings` table. Returns
 * `null` when `localStorage` is unavailable, which the helpers treat as "fall back
 * to the default".
 */
function webCardStore(): SyncCardStore | null {
  return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
}
/** Width (px) of the desktop-only "Friends here" right rail. */
const FRIENDS_RAIL_WIDTH = 320;
/** DOM id on the rail's roster ScrollView (web) so the themed-scrollbar CSS can
 * target JUST that scroll container (the global default wasn't applying here). */
const FRIENDS_RAIL_SCROLL_ID = 'dunbar-friends-rail-scroll';
/**
 * LinkedIn's official brand blue (#0A66C2) for the rail's "Find friends … on
 * LinkedIn" brand mark. Hard-coded rather than a theme token because it is a
 * fixed BRAND color that must read as LinkedIn in both light and dark mode.
 */
const LINKEDIN_BLUE = '#0A66C2';

/**
 * On web, a focusable element (a `Pressable` card, or the search `<input>`) picks
 * up the app-wide amber focus ring (see `global.css`). On the large event-detail
 * card and the search box that ring reads as an unwanted gold OUTLINE/border,
 * which violates the "no borders in UI" rule — so we strip the outline for those
 * controls specifically (their resting background/border still owns the affordance).
 * Typed as the intersection so it drops into both `View`/`Pressable` (ViewStyle)
 * and `TextInput` (TextStyle) style arrays. No-op off web (the props don't exist
 * in native styles).
 */
const webNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as ViewStyle & TextStyle)
    : undefined;

/**
 * Web-only text style that lets a long, unbroken string (typically a URL used as a
 * meet-up title/location) WRAP inside its container instead of forcing horizontal
 * overflow. `overflow-wrap: anywhere` + `word-break: break-word` break the URL at
 * any point when there's no natural break opportunity. No-op off web (RN native
 * has no such style keys), so it's only applied where wrapping is wanted (the
 * inline event-detail card's title / description / address, which show the full
 * value within the width-bounded card).
 */
const webBreakWord =
  Platform.OS === 'web'
    ? ({ overflowWrap: 'anywhere', wordBreak: 'break-word' } as unknown as TextStyle)
    : undefined;

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Instant-transition gate for the Where tab.
 *
 * `WhereScreen` (the real screen below) is a large component: ~40 hooks, a long
 * memo chain and a deep JSX tree. Even though its data hooks return empty on the
 * first render (so there's no heavy DATA compute), mounting the whole tree —
 * running every hook, creating the element tree and committing its native views —
 * was the Where tab's deterministic ~450ms FIRST mount (every first visit landed
 * at 426–575ms while every other tab mounts in <90ms; the cost was NOT
 * `expo-maps`, which is already deferred, nor module-eval, which is negligible).
 *
 * This gate renders ONLY the lightweight header/background shell on the first
 * commit, so the tab TRANSITION itself is instant, then mounts the real screen
 * one interaction-tick later. The shell paints the SAME root + header that
 * `WhereScreen` paints on its own first (empty) frame, so the body simply fills
 * in below the header — no flash of broken/empty chrome. The `noteScreenMount`
 * diagnostic lives HERE so it measures the fast shell commit (what the tab
 * transition actually pays); the `where render-start/-end` breadcrumbs stay in
 * `WhereScreen` to attribute whatever residual cost the deferred body still has.
 */
export default function Where(): React.ReactNode {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    noteScreenMount('where');
    const handle = InteractionManager.runAfterInteractions(() => setReady(true));
    return () => handle.cancel();
  }, []);

  if (ready) return <WhereScreen />;

  // Shell: the SAME root + header WhereScreen paints on its first frame, plus a
  // centered spinner. Data isn't known yet, so showing the spinner here (rather
  // than nothing, or worse the "connect calendar" CTA) means the load indicator
  // is visible from the very first cheap commit and flows seamlessly into
  // WhereScreen's own loading state — no gap, no flash of the connect CTA.
  const landscape = width > height;
  return (
    <View style={[styles.root, { paddingTop: insets.top + (landscape ? Spacing.xs : Spacing.lg) }]}>
      {landscape ? null : (
        <View style={styles.header}>
          <Eyebrow>Where</Eyebrow>
          <Display style={styles.headline}>
            Where and <DisplayEm>When</DisplayEm>
          </Display>
          <Muted style={styles.subhead}>
            Scrub the timeline to revisit where you met people and who was there.
          </Muted>
        </View>
      )}
      <View style={styles.empty} accessibilityLabel="Loading places">
        <ActivityIndicator size="large" color={c.accent} />
      </View>
    </View>
  );
}

/**
 * The location explainer offered beneath "No meet-ups here yet.", per
 * `whereLocationHint`. Two states, because the routes out of them differ — see
 * the Settings row's `LOCATION_ROW_SUB`, which splits for the same reason.
 *
 * Every line here is constrained by what a stamp actually is, and each constraint has
 * already been got wrong once:
 *
 *   - It does NOT put anyone on the map. `searchDisplayMarkers` builds its markers
 *     from the result meet-ups plus the searched pin and never reads the people lists,
 *     so a stamped person reaches the "Added here" avatar strip and nothing else.
 *   - It does NOT record where you met someone — it records where you were standing
 *     when you typed their name.
 *   - It does NOT act RETROACTIVELY, which is the tempting lie in this particular
 *     spot: the user is looking at an empty card and the offer cannot fill it. Saying
 *     so plainly is the difference between an explainer and a bait.
 */
const LOCATION_HINT_COPY: Record<
  Exclude<WhereLocationHint, 'none'>,
  { body: string; action: string; label: string }
> = {
  prime: {
    body: 'Dunbar can note where you are when you add someone by hand, so a later search like this one lists them. It can’t fill in this place — only people you add from now on.',
    action: 'Turn on location',
    label: 'Learn about noting where you add people',
  },
  settings: {
    body: 'Location is off for Dunbar, so people you add by hand aren’t tied to a place.',
    action: 'Turn it on in iOS Settings',
    label: 'Turn on location in iOS Settings',
  },
};

function WhereScreen() {
  // TEMPORARY (Where first-mount attribution): first-render-only breadcrumbs that
  // split the mount window into press→render-start (deferral + navigation),
  // render-start→render-end (synchronous render body) and render-end→mount
  // (commit + effects). The once-per-session de-dupe lives inside the helper so
  // these can be called unconditionally in render (no ref/global read in render).
  notePerfSincePressOnce('where render-start', 'where render-start');
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const innerColor = circleColors[INNER_CIRCLE_KEY]?.color ?? c.accent;
  const isDark = useIsDark();
  const desktop = isDesktopShell();
  const mapText = isDark ? styles.textShadowDark : styles.textShadowLight;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // Whether the native map view exists. Determining this used to be synchronous
  // (`isWhereMapAvailable()`), but that call lazily `require`s `expo-maps` — a
  // ~400ms one-time native-module registration that, paid on this screen's first
  // render, dominated the Where tab's ~450ms first mount. We instead ASSUME the
  // map is available (it effectively always is on a native build) so the layout
  // that expects a map paints correctly from the first frame, then CONFIRM the
  // real value after interactions settle — moving the `expo-maps` require off the
  // mount/interaction path. On the rare build where the module is genuinely
  // absent (build-14 OTA safety), this resolves to `false` a beat later, a
  // one-time correction on an already-map-less screen.
  const [mapAvailable, setMapAvailable] = useState(true);
  useEffect(() => {
    const handle = InteractionManager.runAfterInteractions(() => {
      setMapAvailable(isWhereMapAvailable());
    });
    return () => handle.cancel();
  }, []);

  const { value: allMeetups, loading: meetupsLoading } = useCalendarMeetupsWithStatus();
  const total = allMeetups.length;

  // Freshness trigger: whenever Where regains focus, kick a throttled pull of the
  // connected Google accounts so newly created events and second-account events
  // appear without a manual Manage → Refresh. Fire-and-forget — the sync
  // self-throttles (min-interval gate), guards against overlap, and silently
  // skips when offline; `bumpVersion` inside the import refreshes this view.
  useFocusEffect(
    useCallback(() => {
      triggerGoogleCalendarSync();
    }, []),
  );

  const [searchQuery, setSearchQuery] = useState('');
  // A geocoded free-text PLACE search (e.g. "Cannes"): a red/active pin the map
  // pans to, distinct from the timeline pins. Set for any successful place search.
  const [searchMarker, setSearchMarker] = useState<PlaceMarker | null>(null);
  // Everything associated with the searched LOCATION — the meet-ups there and the
  // people involved — shown as a results list. Null when not in place-search mode.
  const [locationResults, setLocationResults] = useState<LocationSearchResult | null>(null);
  // True after a submitted place search that the geocoder couldn't resolve, so
  // the empty state can say "no places found" instead of "no meet-ups".
  const [searchNotFound, setSearchNotFound] = useState(false);
  // The current map viewport (bounds + center + zoom), fed by WhereMap's debounced
  // `onViewportChange`. AUTHORITATIVE for the desktop rail: friends whose home
  // falls in the visible bounds, and the header city resolved from the CENTER.
  // Declared here (before the search handler) so a place search can RESET it.
  const [viewport, setViewport] = useState<MapViewport | null>(null);
  // Desktop "Group all as <place>" confirm state: `grouping` opens the small
  // prefilled editor on the Friends-here rail; `groupDraft` is the editable place.
  const [grouping, setGrouping] = useState(false);
  const [groupDraft, setGroupDraft] = useState('');
  const [groupBusy, setGroupBusy] = useState(false);
  // Single-flight guard for the desktop "Enrich with LinkedIn" rail action.
  const [enriching, setEnriching] = useState(false);
  // Whether the inline event-detail overlay card is collapsed to a single row
  // (just the event title) instead of its full date/title/description/address/
  // attendee stack. This is the SINGLE SOURCE OF TRUTH for rendering the card.
  //
  // Persistence is DEVICE-LOCAL and never synced (see `@/lib/where-card-memory`):
  // the desktop/web build reads `localStorage` SYNCHRONOUSLY here so the last
  // choice paints with no flash of the wrong state. Native has no synchronous KV
  // store, so it seeds the platform default (MINIMIZED on mobile) and refines it
  // from `AsyncStorage` in the restore effect below — defaulting COLLAPSED means
  // the only possible async correction is collapsed→expanded, never the jarring
  // expanded→collapsed snap-shut. A saved preference always wins over the default.
  const [cardCollapsed, setCardCollapsed] = useState<boolean>(() =>
    Platform.OS === 'web'
      ? readCardCollapsedSync(webCardStore(), cardDefaultCollapsed())
      : cardDefaultCollapsed(),
  );
  // Guard so a slow native restore can't clobber a choice the user has already
  // made this session: once the chevron has been tapped, the mount-time restore
  // stops applying (mirrors `hasUserPickedRingRef` in `circles.tsx`).
  const cardChoiceMadeRef = useRef(false);
  // NATIVE restore, mount-only: `AsyncStorage` is async, so the initial render
  // used the platform default above; refine it to the remembered value now. Skips
  // desktop/web, which already seeded synchronously. The tabs stay mounted, so an
  // in-session tab switch keeps the live in-memory state — this only re-seeds a
  // genuinely fresh session (cold boot or the post-sync `reloadApp()` restart).
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;
    void readCardCollapsed(AsyncStorage, cardDefaultCollapsed()).then((collapsed) => {
      if (cancelled || cardChoiceMadeRef.current) return;
      setCardCollapsed(collapsed);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // The user's EXPLICIT open/minimize of the digest — the ONLY path that persists
  // the choice, and DEVICE-LOCALLY (`AsyncStorage` on native, `localStorage` on
  // desktop/web) so it can never ride the sync snapshot. We remember exactly what
  // the user chose so it survives an app restart. (Auto-collapse on map pan/zoom
  // is intentionally excluded, see `collapseCardOnMapMove`.) Fire-and-forget write
  // on native: rendering is driven off the in-memory `cardCollapsed`, so the async
  // persistence never blocks the toggle.
  const toggleCardCollapsed = useCallback((): void => {
    cardChoiceMadeRef.current = true;
    setCardCollapsed((collapsed) => {
      const next = !collapsed;
      if (Platform.OS === 'web') {
        writeCardCollapsedSync(webCardStore(), next);
      } else {
        void writeCardCollapsed(AsyncStorage, next);
      }
      return next;
    });
  }, []);
  const meetups = useMemo(
    () => filterMeetups(allMeetups, searchQuery),
    [allMeetups, searchQuery],
  );
  const n = meetups.length;

  const placeCoords = usePlaceCoords();
  // Manually-added contacts stamped with where they were added — folded into a
  // location search by coordinate proximity so an "added in Cannes" contact shows
  // up under a Cannes search even without a calendar meet-up there.
  const addedLocations = usePeopleAddedLocations();
  // The offer that explains why the card below might be empty: stamping is off, so
  // nobody could have been tied to this place by hand. Renders only on the
  // empty-searched-place card, and only while there is something left to offer.
  const {
    hint: locationHint,
    activate: activateLocationHint,
    primingModal: locationPrimingModal,
  } = useWhereLocationHint();

  // Reset every place-search result as the user edits the query, so a stale
  // pin/list/empty-state never lingers over a new (unsubmitted) term.
  const clearSearchResults = useCallback((): void => {
    setSearchMarker(null);
    setLocationResults(null);
    setSearchNotFound(false);
  }, []);
  const onSearchChange = useCallback(
    (text: string): void => {
      setSearchQuery(text);
      clearSearchResults();
    },
    [clearSearchResults],
  );

  // Web/desktop: keep Escape from LEAVING the Where page. A bare Escape here used
  // to bubble out of the screen and navigate back to Circles (the default tab),
  // which is unwanted. On Where, Escape should ONLY dismiss an active place-search
  // overlay — the searched pin / results panel / "no places found" state — and
  // otherwise do nothing; it must never navigate away. We intercept it at the
  // document in the CAPTURE phase and stop it (preventDefault +
  // stopImmediatePropagation) so no global / shell / browser-default handler can
  // act on it while Where is focused.
  //
  // Scoped to WHILE THIS SCREEN IS FOCUSED via `useFocusEffect`: when an overlay
  // route (a SidePanel/Dialog such as /person/[id]) is layered ABOVE Where this
  // screen blurs and the listener is removed, so those overlays still close on
  // Escape exactly as before. Web-only (a no-op on native, where there is no
  // `document` and the phone uses the OS back gesture).
  const dismissActiveSearch = useCallback((): void => {
    setSearchQuery('');
    clearSearchResults();
  }, [clearSearchResults]);
  // True when a place-search overlay is up (a searched pin / results panel /
  // "no places found" state, or a live query) — the only thing Escape should
  // close on Where. A boolean, so it only re-registers the listener when the
  // overlay OPENS or CLOSES, not on every keystroke.
  const searchOverlayOpen =
    searchQuery.trim().length > 0 ||
    searchMarker !== null ||
    locationResults !== null ||
    searchNotFound;
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'web' || typeof document === 'undefined') return;
      const doc = document;
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return;
        // Never let Escape leave Where — swallow it before any global handler.
        event.preventDefault();
        event.stopImmediatePropagation();
        // Close an open place-search overlay if one is up; otherwise stay put.
        if (searchOverlayOpen) dismissActiveSearch();
      };
      doc.addEventListener('keydown', onKeyDown, true);
      return () => doc.removeEventListener('keydown', onKeyDown, true);
    }, [searchOverlayOpen, dismissActiveSearch]),
  );

  // A place search RESETS the Where view: drop the red pin on the searched place
  // (the map flies to it), and CLEAR the previous anchor so the rail follows the
  // fresh area instead of whatever event/pin was last focused. Nulling `viewport`
  // makes the rail fall back to the searched coordinate immediately; the map's next
  // `moveend` then feeds the real bounds/center back in.
  const resetToSearchedPlace = useCallback(
    (marker: { location: string; lat: number; lng: number }): void => {
      setSearchMarker({ location: marker.location, lat: marker.lat, lng: marker.lng, focused: true });
      setViewport(null);
    },
    [],
  );

  // Monotonic token so a slow geocode for a superseded query can't overwrite the
  // result of a newer submit (last-write-wins by submit order).
  const searchSeq = useRef(0);

  // Forward-geocode `q` and decide the interaction by priority (shared by the
  // Enter submit AND the debounced auto-fly effect below):
  //   1. Geocodes to a place WITH associated activity → LOCATION results: list the
  //      meet-ups at/near that coord (+ text matches) and the people involved, and
  //      pan the map there. This is the "show everything tied to this place" path.
  //   2. Geocodes but the text ALSO matches meet-ups (e.g. a person coincidentally
  //      named like a town) → keep the plain text-filter timeline.
  //   3. Geocodes to a real place with NO associated activity → pan there with just
  //      the red searched pin ("no meet-ups here yet").
  //   4. Doesn't geocode but matches meet-ups by text → text-filter timeline.
  //   5. Neither → "no places found".
  const runPlaceSearch = useCallback(
    async (q: string): Promise<void> => {
      if (!q) {
        clearSearchResults();
        return;
      }
      searchSeq.current += 1;
      const seq = searchSeq.current;
      const coord = await geocodeQuery(q);
      // Drop a stale result if a newer query superseded this one while in flight.
      if (seq !== searchSeq.current) return;

      const textMatches = filterMeetups(allMeetups, q).length > 0;
      // Only treat the geocode as a real hit when it resolves to a USABLE coordinate
      // (finite, not Null Island). A missing or (0,0) result must never move the map
      // — it falls through to the text-filter timeline or the definitive not-found
      // state instead of flying the camera to a bogus/remote point.
      const usableCoord = coord && isUsableCoord(coord.lat, coord.lng) ? coord : null;

      if (usableCoord) {
        const results = locationSearchResults({
          query: q,
          coord: usableCoord,
          // The searched place's own extent when the geocoder gave one, so a stamp
          // matches on "inside this place" rather than a radius. Usually absent on
          // the phone (see `geocodeQuery`), where the tight fallback applies.
          bounds: usableCoord.bounds,
          meetups: allMeetups,
          placeCoords,
          people: addedLocations,
        });
        if (
          results.meetups.length > 0 ||
          results.people.length > 0 ||
          results.stampedPeople.length > 0
        ) {
          resetToSearchedPlace({ location: q, lat: usableCoord.lat, lng: usableCoord.lng });
          setLocationResults(results);
          setSearchNotFound(false);
          return;
        }
        // A valid place with nothing tied to it: only take over the view when the
        // text doesn't otherwise match (so a person/date search still filters).
        if (!textMatches) {
          resetToSearchedPlace({ location: q, lat: usableCoord.lat, lng: usableCoord.lng });
          setLocationResults(null);
          setSearchNotFound(false);
          return;
        }
      }

      // No usable place (or a place with no activity but a text match): fall back
      // to the text-filter timeline, or "no places found" when nothing resolves.
      // Treat an UNUSABLE coord like a miss so the auto-fly can't re-geocode forever.
      clearSearchResults();
      if (!usableCoord && !textMatches) setSearchNotFound(true);
    },
    [allMeetups, placeCoords, addedLocations, clearSearchResults, resetToSearchedPlace],
  );

  // Enter / "search" key: dismiss the keyboard and resolve the query immediately.
  const handleSearchSubmit = useCallback(async (): Promise<void> => {
    Keyboard.dismiss();
    await runPlaceSearch(searchQuery.trim());
  }, [runPlaceSearch, searchQuery]);

  // AUTO-FLY: recenter the map on a typed place WITHOUT requiring Enter. When the
  // live query has NO local text/place matches (`n === 0`) and hasn't already
  // resolved this query, DEBOUNCE a forward-geocode-and-fly through the SAME
  // `runPlaceSearch` path — so typing "calgary" flies the map even if the user
  // never submits. We only do this for the no-local-match case: when the query
  // DOES match meet-ups (person/date/place-with-activity) the text-filter timeline
  // already answers, so we don't geocode on every keystroke or disturb those.
  // `runPlaceSearch`'s `searchSeq` token guards against out-of-order resolves, and
  // the guard below prevents re-geocoding once a marker / results / not-found has
  // been set for the current query (those are cleared on the next keystroke).
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || n > 0 || searchMarker || locationResults || searchNotFound) return;
    const timer = setTimeout(() => {
      void runPlaceSearch(q);
    }, SEARCH_AUTOFLY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery, n, searchMarker, locationResults, searchNotFound, runPlaceSearch]);

  const places = useMemo(() => locatedPlaces(meetups), [meetups]);
  const markers = useMemo(() => buildPlaceMarkers(places, placeCoords), [places, placeCoords]);

  // Base map pins from ALL meet-ups (unfiltered by the current query). These keep a
  // live, populated map behind the card in EVERY search/filter state — so a query
  // that matches only a virtual / no-coordinate event (e.g. a Zoom "call") still has
  // a real map behind its detail card instead of a blank/remote background — and
  // they anchor the initial camera to a real place regardless of the active filter.
  const basePlaces = useMemo(() => locatedPlaces(allMeetups), [allMeetups]);
  const baseMarkers = useMemo(
    () => buildPlaceMarkers(basePlaces, placeCoords, { mutedColor: c.faint }),
    [basePlaces, placeCoords, c.faint],
  );
  const showBaseMap = mapAvailable && baseMarkers.length > 0;

  useEffect(() => {
    if (places.length > 0) requestGeocode(places);
  }, [places]);

  // Open the map on the user's most-common meet-up place (never Null Island). Uses
  // ALL meet-ups (via `baseMarkers`) so the initial / re-mount view is a real place
  // regardless of any active place filter — never the neutral continental default
  // just because the current filter happens to have no located pins.
  const initialCamera = useMemo(() => {
    const preferred = mostFrequentLocatedPlace(allMeetups);
    const cam = initialCameraTarget(preferred, baseMarkers);
    // Widen the default resting view: `initialCameraTarget` returns a city-ish
    // zoom (INITIAL_PLACE_ZOOM = 12) when centered on a real place. Clamp it to a
    // wider metro-area overview so first load isn't a street-level close-up.
    // `Math.min` leaves the neutral continental fallback (zoom 3, no located pins
    // yet) untouched and never zooms the resting view IN past the default.
    return {
      coordinates: { latitude: cam.latitude, longitude: cam.longitude },
      zoom: Math.min(cam.zoom, DEFAULT_RESTING_ZOOM),
    };
  }, [allMeetups, baseMarkers]);

  const calConnectedSetting = useSetting(CAL_CONNECTED_SETTING_KEY) !== undefined;
  const connected = calConnectedSetting || total > 0;
  const emptyState = whereEmptyState({ connected, meetupCount: total });

  // Live orientation: `useWindowDimensions` re-renders on rotate, so this (and the
  // trackWidth / positions below) reflow immediately. On a phone in landscape the
  // usable HEIGHT is scarce, so we reclaim it — hide the tall header, tighten the
  // paddings, and use a COMPACT scrubber (shorter than portrait, not taller) — so
  // the map gets the room instead of being crushed under a stretched portrait layout.
  const landscape = width > height;
  const scrubHeight = landscape ? 60 : 76;
  const nodeRadius = landscape ? 6 : 5;
  const thumbSize = landscape ? 24 : 22;
  // Max height for the docked event card's scrollable body. Generous enough to
  // show the full event info (date, title, description, address) and the whole
  // attendee list inline, but bounded so the card never blankets the map — longer
  // content scrolls within it; shorter content shrinks to fit.
  const cardScrollMaxHeight = Math.round(height * (landscape ? 0.52 : 0.42));

  const railInset = desktop ? desktopRailInset() : 0;
  // Full-bleed map (mirrors the Circles board): the MAP background extends under
  // the translucent nav rail, while the interactive chrome (header, search box,
  // scrubber, event card, empty state, results panel) is inset PAST the rail so it
  // stays clear + usable. `undefined` off desktop, so those layouts keep their
  // normal gutters unchanged (mobile is untouched).
  const contentLeftInset: number | undefined = desktop ? railInset + Spacing.xl : undefined;
  // On desktop also keep the scrubber clear of the right-side "Friends here" rail
  // (reserved whether or not it's currently populated, so the track never reflows).
  const friendsRailReserve = desktop ? FRIENDS_RAIL_WIDTH + Spacing.xl * 2 : 0;
  // availableTrackWidth already subtracts the left rail inset, the reserved
  // friends rail, and horizontal padding, so the scrubber fills the space
  // between the two rails on desktop (no fixed cap) and the full width on mobile.
  const availableTrackWidth = width - railInset - friendsRailReserve - Spacing.xl * 2;
  const trackWidth = availableTrackWidth;
  const span = Math.max(0, trackWidth - TRACK_INSET * 2);
  const step = n > 1 ? span / (n - 1) : 0;
  const posX = (i: number): number => TRACK_INSET + (n === 1 ? span / 2 : i * step);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const thumbX = useSharedValue(TRACK_INSET);
  const startX = useSharedValue(0);
  const reportedIndex = useSharedValue(0);

  // First-run "scrub the timeline" hint. Mounted only until the one-time seen
  // flag is set, persisted the SAME way as the Circles guided tour
  // (`getSettingSync` / `setSetting`). `hintMounted` gates rendering; `hintVisible`
  // drives the fade-out; `hintDismissed` (below) guards persisting/dismissing twice.
  const [hintMounted, setHintMounted] = useState(() =>
    shouldShowWhereSliderHint(getSettingSync(WHERE_SLIDER_HINT_FLAG_KEY)),
  );
  const [hintVisible, setHintVisible] = useState(true);
  // Guard lives on the UI thread (a shared value, not a ref) so the scrubber's
  // gesture worklets can check-and-set it without touching React state during a
  // gesture, and the flag is only persisted / faded out once.
  const hintDismissed = useSharedValue(false);
  const dismissHint = useCallback(() => {
    void setSetting(WHERE_SLIDER_HINT_FLAG_KEY, '1');
    setHintVisible(false);
  }, []);

  // Re-read the seen flag whenever the tab regains focus (mirrors the Circles
  // tour). The tabs stay mounted, so Settings → "Replay tips" clears the flag
  // while this screen is alive; re-evaluating on focus is what makes the hint
  // reappear on the next visit. Re-arm the gesture guard and fade so a replayed
  // hint animates and dismisses just like a first run.
  useFocusEffect(
    useCallback(() => {
      if (shouldShowWhereSliderHint(getSettingSync(WHERE_SLIDER_HINT_FLAG_KEY))) {
        // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
        hintDismissed.value = false;
        setHintVisible(true);
        setHintMounted(true);
      } else {
        setHintMounted(false);
      }
    }, [hintDismissed]),
  );

  useEffect(() => {
    const last = Math.max(0, n - 1);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- focus the newest meet-up once data/layout settles
    setFocusedIndex(last);
    reportedIndex.value = last;
    thumbX.value = TRACK_INSET + (n === 1 ? span / 2 : last * step);
  }, [n, span, step, reportedIndex, thumbX]);

  // Tapping a map pin SCRUBS to that place's most-recent meet-up (moves the thumb +
  // focus, shows its card, and lets the camera-follow center it). It deliberately
  // does NOT touch the search field — the search box is user-typing-only, so the
  // scrubber never gets locked by a filtered list. Unknown places are a no-op.
  const onMarkerClick = useCallback(
    (place: string): void => {
      const targetIdx = focusIndexForPlace(meetups, place);
      if (targetIdx < 0) return;
      setFocusedIndex(targetIdx);
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      reportedIndex.value = targetIdx;
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      thumbX.value = withTiming(TRACK_INSET + (n === 1 ? span / 2 : targetIdx * step), {
        duration: 200,
      });
    },
    [meetups, n, span, step, reportedIndex, thumbX],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .onStart(() => {
          // The user is actually scrubbing now — retire the first-run hint once.
          if (!hintDismissed.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            hintDismissed.value = true;
            runOnJS(dismissHint)();
          }
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          startX.value = thumbX.value;
        })
        .onUpdate((e) => {
          const x = clamp(startX.value + e.translationX, TRACK_INSET, TRACK_INSET + span);
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          thumbX.value = x;
          const i = n <= 1 ? 0 : clamp(Math.round((x - TRACK_INSET) / step), 0, n - 1);
          if (i !== reportedIndex.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            reportedIndex.value = i;
            runOnJS(setFocusedIndex)(i);
          }
        })
        .onEnd(() => {
          const target = TRACK_INSET + (n === 1 ? span / 2 : reportedIndex.value * step);
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          thumbX.value = withTiming(target, { duration: 160 });
        }),
    [n, span, step, thumbX, startX, reportedIndex, hintDismissed, dismissHint],
  );

  // Scrubber gesture: the drag (which also scrubs) races a bare tap so that a
  // simple tap on the track dismisses the first-run hint too. The tap has no
  // other effect, so it's a no-op once the hint is gone.
  const scrubberGesture = useMemo(() => {
    const tap = Gesture.Tap().onEnd(() => {
      if (!hintDismissed.value) {
        // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
        hintDismissed.value = true;
        runOnJS(dismissHint)();
      }
    });
    return Gesture.Race(pan, tap);
  }, [pan, hintDismissed, dismissHint]);

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: thumbX.value - thumbSize / 2 }],
  }));

  const thumbLabelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: thumbX.value - THUMB_LABEL_WIDTH / 2 }],
  }));

  const idx = Math.min(focusedIndex, Math.max(0, n - 1));
  const focused = n > 0 ? meetups[idx] : undefined;

  // The focused meet-up's pin, if its place is geocoded with usable coords.
  const focusedMarker = useMemo(() => {
    if (!focused?.location) return undefined;
    return markers.find((m) => m.location === focused.location);
  }, [focused, markers]);
  const focusedUsable = !!focusedMarker && isUsableCoord(focusedMarker.lat, focusedMarker.lng);
  // Stable camera-follow target, keyed on the pin's PRIMITIVE coord/location — NOT
  // the marker object identity. A markers-array rebuild (e.g. `bumpVersion()` after
  // a LinkedIn enrich, or any friend-data refresh) yields a FRESH `focusedMarker`
  // object for the SAME pin; without this memo that new identity would re-fire
  // WhereMap's follow-camera effect and yank the camera back onto the focused event
  // even though the user has panned away (the reported "clicking the CTA relocates
  // the map to the Whistler event" bug). Identity now changes ONLY when the focused
  // pin's coordinate/location actually changes (timeline scrub / marker click), so
  // it survives unrelated re-renders and the camera stays put.
  const followLat = focusedUsable ? focusedMarker?.lat : undefined;
  const followLng = focusedUsable ? focusedMarker?.lng : undefined;
  const followLocation = focusedUsable ? focusedMarker?.location : undefined;
  const followMarker = useMemo<PlaceMarker | undefined>(
    () =>
      followLat != null && followLng != null
        ? { location: followLocation ?? '', lat: followLat, lng: followLng }
        : undefined,
    [followLat, followLng, followLocation],
  );

  // "Last location" for a focused meet-up that has NO geocoded pin of its own
  // (virtual / placeholder / not-yet-geocoded): remember the most recent located
  // pin we DID follow, so a pinless event is placed there rather than leaving the
  // map pin-less. Uses React's "store info from previous renders" pattern (a guarded
  // set during render keyed on the follow target's identity) — NOT an effect — so
  // there's no extra commit/paint and no setState-in-effect cascade. `followMarker`
  // is memoized on its primitive coord, so its identity only changes when the pin
  // actually changes. `undefined` until the first located pin is focused.
  const [lastLocatedCoord, setLastLocatedCoord] = useState<
    { latitude: number; longitude: number } | undefined
  >(followMarker ? { latitude: followMarker.lat, longitude: followMarker.lng } : undefined);
  const [seenFollowMarker, setSeenFollowMarker] = useState<PlaceMarker | undefined>(followMarker);
  if (followMarker !== seenFollowMarker) {
    setSeenFollowMarker(followMarker);
    if (followMarker) {
      setLastLocatedCoord({ latitude: followMarker.lat, longitude: followMarker.lng });
    }
  }

  // When the focused event has no pin of its own, drop a RED focused pin at the
  // last-known location (WhereMap renders `followFallback` with the pin-focused art,
  // north-lifted, and recenters the camera on this TRUE coordinate). Seed with the
  // initial resting camera when nothing located has been focused yet, so the very
  // first focused-but-pinless event still gets a pin. `undefined` whenever the
  // focused event HAS its own usable pin (then `followMarker` drives everything) so
  // only one red pin is ever present, and it follows focus changes.
  const followFallback = useMemo<
    { coordinates: { latitude: number; longitude: number }; zoom: number } | undefined
  >(() => {
    if (!focused || focusedUsable) return undefined;
    const coordinates = lastLocatedCoord ?? {
      latitude: initialCamera.coordinates.latitude,
      longitude: initialCamera.coordinates.longitude,
    };
    return { coordinates, zoom: initialCamera.zoom };
  }, [focused, focusedUsable, lastLocatedCoord, initialCamera]);

  // The place the "Friends here" rail gathers around: a live place-search takes
  // precedence over the scrubbed meet-up's place. Desktop-only surface.
  const focusedLocationName = searchMarker?.location ?? focused?.location;
  // The focused COORDINATE for city-scale rail broadening (Workstream A): the
  // searched pin's coord when place-searching, else the scrubbed meet-up's
  // geocoded pin. `null` when the focus has no usable coordinate (the rail then
  // falls back to exact-tag + address-component matching only).
  const focusedCoord = useMemo<{ lat: number; lng: number } | null>(() => {
    if (searchMarker && isUsableCoord(searchMarker.lat, searchMarker.lng)) {
      return { lat: searchMarker.lat, lng: searchMarker.lng };
    }
    if (focusedMarker && isUsableCoord(focusedMarker.lat, focusedMarker.lng)) {
      return { lat: focusedMarker.lat, lng: focusedMarker.lng };
    }
    return null;
  }, [searchMarker, focusedMarker]);
  const handleViewportChange = useCallback((next: MapViewport): void => {
    setViewport(next);
  }, []);
  // Auto-collapse the inline event overlay card the moment the user starts panning
  // or zooming the map, so a grabbed map isn't left half-covered by the expanded
  // card (the user can still re-expand it with the chevron afterward). Wired to
  // WhereMap's USER-gesture signal (`movestart` with a DOM `originalEvent`), so a
  // programmatic follow/fly-to — focusing an event or a place search — does NOT
  // collapse it. Idempotent: it only flips EXPANDED → collapsed and, when already
  // collapsed, returns the SAME state so React bails out of the re-render — so the
  // repeated `movestart` events within a single drag/zoom can't thrash state.
  //
  // Deliberately does NOT persist: this collapse is a transient, in-session
  // convenience (get the card out of the way of the map the user just grabbed).
  // If the user deliberately left the digest OPEN, panning the map shouldn't
  // permanently erase that preference for the next session — so only the explicit
  // chevron toggle (`toggleCardCollapsed`) writes to settings, never this path.
  const collapseCardOnMapMove = useCallback((): void => {
    setCardCollapsed((collapsed) => (collapsed ? collapsed : true));
  }, []);
  // Prefer the viewport center for city resolution (so panning to Vancouver names
  // the rail "Vancouver"); fall back to the focused pin before the first viewport.
  const cityCoord = viewport?.center ?? focusedCoord;
  // Resolve the coordinate to place names so the rail works at city scale even when
  // the pinned string is a bare street address (e.g. "8999B Trudy's Landing", which
  // has no city token). Reverse geocode is desktop-only and async; it returns EMPTY
  // until (or unless) a place resolves. `city` is the municipality for DISPLAY
  // ("Vancouver"), `region` the broader aggregate ("Metro Vancouver Regional
  // District"), and `candidates` the generous match list.
  const focusedPlace = useFocusedCity(cityCoord, desktop);
  // The enclosing TOWN of the focused event's PIN, reverse-geocoded from its
  // COORDINATE (never the raw venue string). When the viewport is zoomed such that
  // its center — and the sparse sample grid — miss a small municipality (e.g. the
  // Resort Municipality of Whistler, whose polygon a wide viewport's grid can skip
  // entirely), `focusedPlace.city`/`viewportCities` come back empty even though the
  // selected event sits squarely in a real town. This recovers that town so the
  // LinkedIn CTA targets "Whistler" rather than prompting. Reverse-geocode is
  // coordinate-cached, so before the first viewport (when `cityCoord === focusedCoord`)
  // this shares the same request as `focusedPlace` and costs nothing extra.
  const pinnedPlace = useFocusedCity(focusedCoord, desktop);
  // The DISTINCT municipalities the viewport currently spans (resolved from its
  // center + corners). When the visible area covers Vancouver + Burnaby + North &
  // West Vancouver this holds all four — driving both the header ("In this area"
  // when >1) and the coordless matcher fallback (so a coordless friend in ANY of
  // them is included, not just the center city). [] until bounds/geocode resolve.
  const viewportCities = useViewportCities(viewport?.bounds ?? null, desktop);
  // Stable content key for the (fresh-identity-each-render) municipality array, so
  // the memos below don't churn when the set is unchanged.
  const viewportCitiesKey = viewportCities.join('\u0001');
  // The city NAME the CTA buttons DISPLAY ("Create a <City> circle", "Find friends
  // in <City> on LinkedIn"). RULE: only name a SINGLE recognizable municipality —
  //   - >1 municipality in view → `undefined` (the CTAs use their NEUTRAL "…this
  //     area" copy; naming one city would be wrong and "In this area" is not a
  //     place to name a circle),
  //   - exactly one in view → that municipality,
  //   - none resolved yet → the viewport-CENTER municipality (`focusedPlace.city`)
  //     as it resolves — which is NULL in an unincorporated/electoral tract, again
  //     yielding neutral copy.
  // Never falls back to `focusedPlace.region`: that is a regional/electoral
  // AGGREGATE (e.g. "Area D (Elaho/Garibaldi)", "Metro Vancouver Regional
  // District"), which must never surface as a place name in the UI.
  // The LARGEST in-view municipality (by geocoder population/importance, with a
  // tiny built-in metro fallback — see `largest-city.ts`), so a multi-city viewport
  // enriches the BIGGEST metro (Vancouver) rather than whichever town sits under
  // the center (Whistler). `undefined` until it resolves / when nothing is in view.
  const largestViewportCity = useLargestCity(viewportCities, desktop);
  // The CITY parsed from the focused event's STRUCTURED address (e.g. "Vancouver"
  // out of "Vogue Theatre, 918 Granville St, Vancouver, BC V6Z 1L2, Canada"). The
  // parser returns ONLY a real city component — the venue/street line is discarded
  // — so this is never the raw location string. A LAST-resort fallback used only
  // when the viewport resolves no city of its own.
  const focusedEventCity = useMemo<string | undefined>(
    () => structuredAddressCity(focused?.location),
    [focused?.location],
  );
  // SPECIFIC matching names only — EVERY in-view municipality plus the raw search
  // term the user typed (e.g. "vancouver"). Deliberately EXCLUDES the broad
  // region/province and the focused event's street: matching is coordinate-
  // authoritative (the viewport bounds), so these names only ever match a friend
  // we CAN'T geolocate, and then on ANY specific city currently in view — so a
  // coordless friend in a non-center in-view municipality still shows.
  const matchNames = useMemo<string[]>(() => {
    const names = [...viewportCities];
    // Before the sample points resolve, still match on the center city.
    if (focusedPlace.city && !names.includes(focusedPlace.city)) names.push(focusedPlace.city);
    const term = searchMarker?.location?.trim();
    if (term) names.push(term);
    return names;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewportCities identity varies; viewportCitiesKey captures its content
  }, [viewportCitiesKey, focusedPlace.city, searchMarker]);
  // Whether the focused event's PIN is currently framed by the viewport. The event
  // may only anchor the resolved city as a LAST resort, and only while its pin is on
  // screen — pan it away and it stops mattering. Before the first viewport
  // (viewport === null, right after focusing an event while the map frames it) we
  // treat the pin as in view so clicking an event resolves its city immediately.
  const eventPinInView = useMemo<boolean>(() => {
    if (!focusedCoord) return false;
    if (!viewport?.bounds) return true;
    return pointInBounds(focusedCoord, viewport.bounds);
  }, [focusedCoord, viewport]);
  // FIRST PASS — the friends whose pins actually fall inside the viewport, with NO
  // resolved-city union (the 5th arg is omitted). Its DOMINANT home municipality is
  // the "who is genuinely on screen" signal (`viewportDominantCity`). Because this
  // pass never sees a resolved city, feeding its dominant into `resolvedAreaCity`
  // below CANNOT create a self-reinforcing loop — a wrong city can't union its own
  // out-of-view residents in here and then re-win on the next render. (This is a
  // second matcher pass; each pass is pure and in-memory, and neither reloads on
  // pan/zoom — the store read is keyed on the data version, not the viewport.)
  const { dominantCity: viewportDominantCity } = useFriendsHere(
    matchNames,
    focusedCoord,
    viewport?.bounds ?? null,
    desktop,
  );
  // THE single on-screen city. ONE value drives the header, the CTA labels, AND the
  // roster, so they can never disagree (no "Whistler" header over a Squamish
  // roster). The VIEWPORT always wins over the focused event. Precedence:
  //   - >1 municipality in view → undefined (ambiguous multi-city zoom → the header
  //     reads the neutral "In this area" and the roster stays strictly viewport).
  //   - else the DOMINANT in-view friend municipality (who is actually on screen),
  //   - then the reverse-geocoded viewport CENTER,
  //   - then the single municipality the sparse sample grid named,
  //   - and ONLY when the viewport named NOTHING at all, the focused event's town
  //     (its structured-address city, then its enclosing pinned town) — and only
  //     while the event pin is still framed (`eventPinInView`).
  // The event/pinned-town is the LAST resort so a barely-on-screen event (e.g. Rick
  // Alder's Whistler AGM at the top edge while the map is over Squamish) can never
  // override the area the viewport is really showing.
  const resolvedAreaCity = useMemo<string | undefined>(() => {
    if (viewportCities.length > 1) return undefined;
    const single = viewportCities.length === 1 ? viewportCities[0] : undefined;
    const eventCity = eventPinInView
      ? focusedEventCity?.trim() || pinnedPlace.city?.trim()
      : undefined;
    return (
      viewportDominantCity?.trim() ||
      focusedPlace.city?.trim() ||
      single?.trim() ||
      eventCity ||
      undefined
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewportCities identity varies; viewportCitiesKey captures its content
  }, [
    viewportCitiesKey,
    viewportDominantCity,
    focusedPlace.city,
    focusedEventCity,
    pinnedPlace.city,
    eventPinInView,
  ]);
  // The rail header + CTA name the SAME resolved city; the neutral "In this area"
  // shows only when the viewport spans several municipalities (resolvedAreaCity is
  // undefined then). Kept identical to the roster city so the two never diverge.
  const focusedCityName = resolvedAreaCity;
  const railCityLabel = useMemo<string | undefined>(
    () => resolvedAreaCity ?? (viewportCities.length > 1 ? IN_THIS_AREA_LABEL : undefined),
    [resolvedAreaCity, viewportCities],
  );
  // SECOND PASS — the ACTUAL roster: the viewport pins UNIONed with the resolved
  // city's residents (see `friendsHere`'s `resolvedCity`), using the SAME
  // `resolvedAreaCity` the header shows, so the roster and header always agree.
  const {
    people: friendsHereList,
    knownHomeCount,
    guessedIds,
    dominantCity: inViewDominantCity,
  } = useFriendsHere(matchNames, focusedCoord, viewport?.bounds ?? null, desktop, resolvedAreaCity);
  // The real municipality the CTA actually SEARCHES on LinkedIn. It MUST match the
  // city the CTA DISPLAYS, so `resolvedAreaCity` — the ONE viewport-resolved city
  // that drives the header, the CTA label, AND the roster — LEADS. When the
  // viewport resolves its own city (Vancouver), the click searches THAT city; the
  // focused timeline event can no longer leak a different town (the reported bug:
  // label "Vancouver", but the click searched the Whistler event's town).
  //
  // `resolveEnrichCity` is now only the FALLBACK for when `resolvedAreaCity` is
  // undefined — i.e. the viewport resolved no single city: a MULTI-city zoom (the
  // header reads the neutral "…this area", but a LinkedIn geo search still needs
  // ONE region, so target the LARGEST in-view metro), or a genuinely city-less
  // viewport (open water / an electoral tract with no in-view friends), where the
  // focused event's STRUCTURED-address city, then its enclosing pinned town, are a
  // legitimate LAST resort. EVERY input is a real city NAME — never the event's
  // venue/street ("8999B Trudy's Landing") or the raw search term, since LinkedIn's
  // geo resolver rejects anything that isn't a real place. `undefined` only when
  // NOTHING resolves anywhere, so the CTA prompts the user to pan/zoom to a city.
  const enrichCityName = useMemo<string | undefined>(
    () =>
      resolvedAreaCity ??
      resolveEnrichCity({
        inViewCity: inViewDominantCity,
        focusedEventCity,
        viewportCities,
        largestCity: largestViewportCity,
        focusedCity: focusedPlace.city,
        pinnedCity: pinnedPlace.city,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewportCities identity varies; viewportCitiesKey captures its content
    [
      resolvedAreaCity,
      inViewDominantCity,
      focusedEventCity,
      largestViewportCity,
      focusedPlace.city,
      pinnedPlace.city,
      viewportCitiesKey,
    ],
  );
  // Display the roster A–Z by first name (the leading token of the display
  // name), tie-broken by full name. Ordering is purely cosmetic — the counts
  // and the "Group all as" ids derive from `friendsHereList` and are unaffected.
  const friendsHereSorted = useMemo(() => {
    const firstName = (p: (typeof friendsHereList)[number]) => (p.name ?? '').trim().split(/\s+/)[0] ?? '';
    return [...friendsHereList].sort((a, b) => {
      const byFirst = firstName(a).localeCompare(firstName(b), undefined, { sensitivity: 'base' });
      return byFirst !== 0 ? byFirst : (a.name ?? '').localeCompare(b.name ?? '', undefined, { sensitivity: 'base' });
    });
  }, [friendsHereList]);

  // "Group all as <place>" — create a real, named GROUP CIRCLE that every matched
  // friend JOINS in addition to their closeness ring (multi-membership; nobody's
  // ring changes). We keep writing the NON-DESTRUCTIVE `source:'location'` tag too:
  // the tag powers the rail's "Friends here" matching, while the group circle is
  // the durable, user-visible grouping on the Circles board. Both are idempotent,
  // so re-running as more friends are enriched only adds the newcomers. On success
  // we offer an Undo that removes exactly what THIS run added — the newly-tagged
  // rows AND the newly-added group memberships (never touching closeness).
  const applyGroup = useCallback(async (): Promise<void> => {
    const place = groupDraft.trim();
    if (!place || groupBusy) return;
    setGroupBusy(true);
    const ids = friendsHereList.map((p) => p.id);
    const changed = await addLocationTagToPeople(ids, place);
    const grouped = await groupPeopleAs(place, ids);
    setGroupBusy(false);
    setGrouping(false);
    if (ids.length === 0) return;
    showUndoToast(
      `Grouped ${ids.length} ${ids.length === 1 ? 'friend' : 'friends'} as “${place}”`,
      () => {
        void removeLocationTagFromPeople(changed, place);
        if (grouped) {
          for (const personId of grouped.added) {
            void removePersonFromGroupCircle(grouped.group.id, personId);
          }
        }
      },
    );
  }, [groupDraft, groupBusy, friendsHereList]);

  const openGroup = useCallback((): void => {
    // Prefill the editable group name with the viewport-resolved CITY ("Vancouver"),
    // never the raw pinned street — the group circle is named after the area in view.
    setGroupDraft(focusedCityName ?? '');
    setGrouping(true);
  }, [focusedCityName]);

  // Desktop-only: enrich the CITY/area currently in focus from LinkedIn. We search
  // the broadened city term (matching Workstream A), not the raw pinned address, so
  // enrichment and the rail agree on "the area in focus". The desktop writes the
  // resulting `source:'location'` tags straight to the shared DB, so on success we
  // bump the store to force the rail's `useFriendsHere` to re-read and fill in.
  // Single-flight: the button is disabled while a run is in progress.
  const enrichWithLinkedin = useCallback(async (): Promise<void> => {
    if (enriching) return;
    // Search the SAME city the CTA displays: `enrichCityName` now leads with
    // `resolvedAreaCity` (the viewport-resolved label), falling back to the
    // largest in-view metro / focused-event town ONLY when the viewport resolved
    // no single city (a multi-city zoom whose CTA reads the neutral "…this area"
    // still targets a real region on LinkedIn). So a Vancouver viewport searches
    // Vancouver — never the focused Whistler event's town.
    const term = (enrichCityName ?? '').trim();
    // Dev-only diagnostic (surfaces in the desktop `[appview]` logs): show every signal
    // the resolver saw and what it chose, so a viewport that fails to resolve a city
    // (e.g. a Vancouver waterfront center) is debuggable. Non-PII — viewport coords
    // are already sent to the basemap/geocoder; friend data is a COUNT + city name.
    // Gated behind the desktop DUNBAR_DEBUG flag (injected as globalThis.__dunbarDebug by
    // preload-app.js; see debug-flag.ts) so a normal `npm start` stays quiet. Enable with
    // `DUNBAR_DEBUG=1 npm start`. Off-desktop the flag is undefined, so this never prints.
    if (isDebugLoggingEnabled()) {
      console.log(
        `[linkedin-geo] resolve: center=${
          viewport?.center ? `${viewport.center.lat.toFixed(4)},${viewport.center.lng.toFixed(4)}` : 'none'
        } bounds=${
          viewport?.bounds
            ? `${viewport.bounds.west.toFixed(3)},${viewport.bounds.south.toFixed(3)},${viewport.bounds.east.toFixed(3)},${viewport.bounds.north.toFixed(3)}`
            : 'none'
        } inViewFriends=${friendsHereList.length} dominantCity=${inViewDominantCity ?? 'none'} pin=${
          focusedCoord ? `${focusedCoord.lat.toFixed(4)},${focusedCoord.lng.toFixed(4)}` : 'none'
        } pinnedCity=${pinnedPlace.city ?? 'none'} focusedEventCity=${focusedEventCity ?? 'none'} viewportCities=[${viewportCities.join('|')}] largest=${largestViewportCity ?? 'none'} centerCity=${focusedPlace.city ?? 'none'} → resolved=${term || 'NONE (pill)'}`,
      );
    }
    if (!term) {
      // Never silently no-op: without a resolved city there's nothing to search,
      // so tell the user how to get one instead of leaving the tap dead. This is
      // neutral GUIDANCE, not a failure — an Info pill, not an error toast.
      showInfoPill('Pan or zoom to a city to find friends on LinkedIn.');
      return;
    }
    setEnriching(true);
    try {
      // Ensure auth first; when already signed in the shell resolves immediately.
      const auth = await linkedinAuthOpen();
      if (auth.ok && auth.authenticated === false) {
        showErrorToast(`Sign in to LinkedIn to enrich “${term}”.`);
        return;
      }
      const result = await linkedinGeoSearch(term);
      if (!result.ok) {
        showErrorToast(
          result.needsAuth
            ? `Sign in to LinkedIn to enrich “${result.searched || term}”.`
            : result.canceled
              ? 'LinkedIn enrichment canceled.'
              : `Couldn’t enrich “${result.searched || term}”. ${result.error}`.trim(),
        );
        return;
      }
      if (result.needsAuth) {
        showErrorToast(`Sign in to LinkedIn to enrich “${result.searched || term}”.`);
        return;
      }
      if (result.canceled) {
        showErrorToast('LinkedIn enrichment canceled.');
        return;
      }
      const n = result.enriched ?? result.matched ?? 0;
      const place = result.searched || term;
      showSuccessToast(
        n > 0
          ? `Enriched ${n} ${n === 1 ? 'friend' : 'friends'} in “${place}”.`
          : `No new friends found in “${place}”.`,
      );
      // The desktop wrote tags directly to the DB — bump so the rail re-reads.
      bumpVersion();
    } finally {
      setEnriching(false);
    }
    // The extra deps are read only by the TEMP `[linkedin-geo]` diagnostic above.
  }, [
    enriching,
    enrichCityName,
    viewport,
    friendsHereList,
    inViewDominantCity,
    focusedCoord,
    pinnedPlace.city,
    focusedEventCity,
    viewportCities,
    largestViewportCity,
    focusedPlace.city,
  ]);

  const displayMarkers = useMemo(
    () =>
      buildPlaceMarkers(places, placeCoords, {
        focusedPlace: focused?.location,
        focusedColor: innerColor,
        mutedColor: c.faint,
      }),
    [places, placeCoords, focused?.location, innerColor, c.faint],
  );

  // Keep a live map behind the event-detail card in the focused (timeline) view:
  // prefer the filtered pins, but when the current filter has NO located pins (e.g.
  // the only match is a virtual / Zoom event) fall back to the base pins so the card
  // never floats over a blank/remote background. The focused-pin follow is gated on
  // a usable coordinate below, so falling back to base pins never moves the camera.
  const focusedMapMarkers = displayMarkers.length > 0 ? displayMarkers : baseMarkers;
  const showMap = mapAvailable && focusedMapMarkers.length > 0;
  const filteredEmpty = total > 0 && n === 0;

  // A place search is IN-FLIGHT when the live query has NO local matches and the
  // debounced forward-geocode auto-fly hasn't resolved yet: no searched pin, no
  // location results, and not yet a definitive miss. This is exactly the guard the
  // auto-fly effect uses to (re)schedule a geocode, so the auto-fly is guaranteed
  // to resolve this to a marker / results / `searchNotFound` — making it always
  // transient. While it holds we keep the MAP visible instead of flashing the
  // "No meet-ups match your search." empty state (which would otherwise appear for
  // the whole debounce + geocode window before the map recenters).
  const placeSearchPending =
    searchQuery.trim().length > 0 &&
    n === 0 &&
    searchMarker === null &&
    locationResults === null &&
    !searchNotFound;

  // A place search that geocoded successfully pans the map to the searched point,
  // with the searched pin drawn as the red/active pin (rendered last → on top).
  // Only when the native map is available.
  const showSearchMap = mapAvailable && searchMarker !== null;
  // Cap the results panel so the map always keeps room behind it — a larger share
  // in landscape (scarce height) reads fine because the list scrolls.
  const resultsPanelMaxHeight = Math.round(height * (landscape ? 0.72 : 0.46));
  const searchCamera = searchMarker
    ? {
        coordinates: { latitude: searchMarker.lat, longitude: searchMarker.lng },
        zoom: SEARCHED_PLACE_ZOOM,
      }
    : undefined;
  // Base map markers for a place search: the located pins of every result meet-up
  // (muted), plus the searched place as the focused red pin appended LAST so it
  // composites on top (WhereMap re-partitions focused pins to the end regardless).
  const searchDisplayMarkers = useMemo<PlaceMarker[]>(() => {
    if (!searchMarker) return [];
    const resultPlaces = locationResults ? locatedPlaces(locationResults.meetups) : [];
    const resultMarkers = buildPlaceMarkers(resultPlaces, placeCoords, {
      mutedColor: c.faint,
    });
    return [
      ...resultMarkers,
      {
        location: searchMarker.location,
        lat: searchMarker.lat,
        lng: searchMarker.lng,
        focused: true,
        color: innerColor,
      },
    ];
  }, [searchMarker, locationResults, placeCoords, innerColor, c.faint]);

  notePerfSincePressOnce('where render-end', 'where render-end');

  return (
    // Desktop shell: the ROOT is full-bleed (left:0) so the map slides UNDER the
    // translucent nav rail like the Circles board; the interactive chrome below is
    // individually inset by `contentLeftInset` to clear the rail. Mobile is
    // unaffected (contentLeftInset is undefined, root keeps no left padding).
    <View
      style={[styles.root, { paddingTop: insets.top + (landscape ? Spacing.xs : Spacing.lg) }]}>

      {/* Hide the tall title/subhead in landscape to give the map + timeline the
          scarce vertical space (tilt-to-reveal). Portrait keeps the full header. */}
      {landscape ? null : (
        <View style={[styles.header, contentLeftInset != null && { paddingLeft: contentLeftInset }]}>
          <Eyebrow>Where</Eyebrow>
          <Display style={styles.headline}>
            Where and <DisplayEm>When</DisplayEm>
          </Display>
          <Muted style={styles.subhead}>
            Scrub the timeline to revisit where you met people and who was there.
          </Muted>
        </View>
      )}

      {/* When a connected Google account's refresh token was rejected, auto-sync
          can no longer pull its events — surface a reconnect prompt here (the
          screen where missing events are most visible). Renders nothing when no
          connected account needs re-auth. Inset to clear the desktop nav rail. */}
      <View
        style={[styles.reauthWrap, contentLeftInset != null && { paddingLeft: contentLeftInset }]}>
        <CalendarReauthBanner />
      </View>

      {total > 0 ? (
        <View
          style={[
            styles.searchWrap,
            landscape && styles.searchWrapLandscape,
            desktop && styles.searchWrapDesktop,
            contentLeftInset != null && { paddingLeft: contentLeftInset },
          ]}>
          <View style={[styles.search, !desktop && isDark && styles.searchDark]}>
            <Text style={[styles.searchIcon, !desktop && isDark && styles.searchIconDark]}>⌕</Text>
            <TextInput
              value={searchQuery}
              onChangeText={onSearchChange}
              placeholder="Search by person, place, or date"
              placeholderTextColor={
                !desktop && isDark ? styles.searchPlaceholderDark.color : styles.searchPlaceholder.color
              }
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => {
                void handleSearchSubmit();
              }}
              style={[styles.searchInput, !desktop && isDark && styles.searchInputDark, webNoOutline]}
            />
            {searchQuery.length > 0 ? (
              <Pressable
                onPress={() => {
                  setSearchQuery('');
                  clearSearchResults();
                  Keyboard.dismiss();
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Clear search">
                <Text style={[styles.searchClear, !desktop && isDark && styles.searchClearDark]}>✕</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {locationResults ? (
        <View style={styles.main}>
          {showSearchMap ? (
            <DeferredWhereMap
              style={whereMapWrapStyle(c)}
              markers={searchDisplayMarkers}
              initialCamera={searchCamera}
              onMarkerClick={onMarkerClick}
              followMarker={searchMarker ?? undefined}
              followZoom={SEARCHED_PLACE_ZOOM}
              onViewportChange={desktop ? handleViewportChange : undefined}
            />
          ) : null}
          <ScrollView
            style={[
              styles.resultsPanel,
              { maxHeight: resultsPanelMaxHeight },
              contentLeftInset != null && { paddingLeft: contentLeftInset },
            ]}
            contentContainerStyle={[
              styles.resultsPanelContent,
              { paddingBottom: insets.bottom + Spacing.md },
            ]}
            showsVerticalScrollIndicator={false}>
            <Eyebrow style={styles.resultsTitle} numberOfLines={1}>
              Around “{searchMarker?.location}”
            </Eyebrow>
            <Muted style={styles.resultsMeta}>{locationResultsSummary(locationResults)}</Muted>

            {/* Two DIFFERENT associations, kept in labelled groups so it is never
                ambiguous which one a face came from: people you shared a calendar
                meet-up with near here, and people you merely ADDED while standing
                near here. Both strips link to the person; only the first means
                anything happened at this place. */}
            {locationResults.people.length > 0 ? (
              <>
                <Muted style={styles.peopleGroupLabel}>At meet-ups here</Muted>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.peopleStrip}>
                  {locationResults.people.map((p) => (
                    <Pressable
                      key={p.id}
                      onPress={() => router.push(`/person/${p.id}`)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${p.name}`}
                      style={styles.personChip}>
                      <Avatar id={p.id} initials={p.initials} size={44} photoUri={p.photoUri} />
                      <Muted style={styles.personChipName} numberOfLines={1}>
                        {p.name.split(/\s+/)[0]}
                      </Muted>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            ) : null}

            {locationResults.stampedPeople.length > 0 ? (
              <>
                <Muted style={styles.peopleGroupLabel}>Added here</Muted>
                <Muted style={styles.peopleGroupNote}>
                  Where you were standing when you added them by hand — not somewhere you met.
                </Muted>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.peopleStrip}>
                  {locationResults.stampedPeople.map((p) => (
                    <Pressable
                      key={p.id}
                      onPress={() => router.push(`/person/${p.id}`)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${p.name}`}
                      style={styles.personChip}>
                      <Avatar id={p.id} initials={p.initials} size={44} photoUri={p.photoUri} />
                      <Muted style={styles.personChipName} numberOfLines={1}>
                        {p.name.split(/\s+/)[0]}
                      </Muted>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            ) : null}

            {locationResults.meetups.map((m) => (
              <Card key={`${m.when}-${m.location ?? 'none'}`} style={styles.resultCard}>
                <Eyebrow style={styles.resultCardWhen} numberOfLines={1}>
                  {formatWhen(m.when)}
                </Eyebrow>
                <Body
                  style={[
                    styles.cardLine,
                    m.titles.length > 0 ? styles.eventTitle : styles.cardPlaceholder,
                  ]}
                  numberOfLines={1}
                  ellipsizeMode="tail">
                  {m.titles.length > 0 ? m.titles.join(' · ') : '—'}
                </Body>
                <Body
                  style={[styles.cardLine, styles.place]}
                  numberOfLines={1}
                  ellipsizeMode="tail">
                  {m.location}
                </Body>
                {m.people.length > 0 ? (
                  <View style={styles.resultPeopleRow}>
                    <Avatar
                      id={m.people[0].id}
                      initials={m.people[0].initials}
                      size={28}
                      photoUri={m.people[0].photoUri}
                    />
                    <Body style={styles.resultPersonName} numberOfLines={1}>
                      {m.people[0].name}
                    </Body>
                    {moreAttendeesLabel(m.people.length) ? (
                      <Muted style={styles.morePeople} numberOfLines={1}>
                        {moreAttendeesLabel(m.people.length)}
                      </Muted>
                    ) : null}
                  </View>
                ) : null}
              </Card>
            ))}
          </ScrollView>
        </View>
      ) : filteredEmpty ? (
        showSearchMap ? (
          <View style={styles.main}>
            <DeferredWhereMap
              style={whereMapWrapStyle(c)}
              markers={searchDisplayMarkers}
              initialCamera={searchCamera}
              onMarkerClick={onMarkerClick}
              followMarker={searchMarker ?? undefined}
              followZoom={SEARCHED_PLACE_ZOOM}
              onViewportChange={desktop ? handleViewportChange : undefined}
            />
            <View
              style={[
                styles.cardDock,
                styles.cardDockOverlay,
                // Sit in the corridor between the two desktop rails (see the focused
                // card dock below for the rationale).
                desktop && {
                  paddingLeft: desktopRailInset() + Spacing.xl,
                  paddingRight: friendsRailReserve,
                },
              ]}>
              <Card style={styles.card}>
                <View style={styles.cardBody}>
                  <Eyebrow style={[styles.cardWhen, mapText]} numberOfLines={1}>
                    Search result
                  </Eyebrow>
                  <Body
                    style={[styles.cardLine, styles.place, mapText]}
                    numberOfLines={1}
                    ellipsizeMode="tail">
                    {searchMarker?.location}
                  </Body>
                  <Muted style={[styles.cardLine, styles.cardPlaceholder]} numberOfLines={1}>
                    No meet-ups here yet.
                  </Muted>
                  {/* The one place the location offer is made: the user searched a
                      real place and Dunbar had nothing for it, so the gap is on
                      screen and they asked for it. `prime` opens the soft-ask —
                      never the OS prompt directly. */}
                  {locationHint === 'none' ? null : (
                    <Pressable
                      onPress={activateLocationHint}
                      accessibilityRole="button"
                      accessibilityLabel={LOCATION_HINT_COPY[locationHint].label}
                      style={styles.locationHint}>
                      <Muted style={[styles.cardLine, styles.locationHintBody]}>
                        {LOCATION_HINT_COPY[locationHint].body}
                      </Muted>
                      <Body style={[styles.cardLine, styles.locationHintAction]}>
                        {LOCATION_HINT_COPY[locationHint].action}
                      </Body>
                    </Pressable>
                  )}
                </View>
              </Card>
            </View>
          </View>
        ) : searchNotFound ? (
          <View style={[styles.empty, contentLeftInset != null && { paddingLeft: contentLeftInset }]}>
            <Muted style={styles.emptyText}>
              {`No places found for “${searchQuery.trim()}”.`}
            </Muted>
          </View>
        ) : placeSearchPending ? (
          // The typed query has no local matches and the auto-fly geocode hasn't
          // resolved yet: keep the map on screen (base pins) rather than flashing
          // "No meet-ups match your search." before the map recenters. Once the
          // geocode resolves this branch gives way to the searched-place map,
          // the results panel, or the definitive "No places found" state.
          <View style={styles.main}>
            {showBaseMap ? (
              <DeferredWhereMap
                style={whereMapWrapStyle(c)}
                markers={baseMarkers}
                initialCamera={initialCamera}
                onMarkerClick={onMarkerClick}
                followZoom={SELECTED_PLACE_ZOOM}
                onViewportChange={desktop ? handleViewportChange : undefined}
              />
            ) : null}
          </View>
        ) : (
          <View style={[styles.empty, contentLeftInset != null && { paddingLeft: contentLeftInset }]}>
            <Muted style={styles.emptyText}>No meet-ups match your search.</Muted>
          </View>
        )
      ) : focused ? (
        <>
          <View style={styles.main}>
            {showMap ? (
              <DeferredWhereMap
                style={whereMapWrapStyle(c)}
                markers={focusedMapMarkers}
                initialCamera={initialCamera}
                onMarkerClick={onMarkerClick}
                followMarker={followMarker}
                followFallback={followFallback}
                followZoom={SELECTED_PLACE_ZOOM}
                onViewportChange={desktop ? handleViewportChange : undefined}
                onUserPanZoom={collapseCardOnMapMove}
              />
            ) : null}

            <View
              style={[
                styles.cardDock,
                showMap && styles.cardDockOverlay,
                // The overlay is absolutely positioned at left:0/right:0, so it sits
                // in the corridor BETWEEN the two desktop rails: inset its left past
                // the nav rail and its right past the "Friends here" rail, so the
                // card is neither hidden under the nav rail nor clipped by the
                // friends rail. Mobile keeps the full-width dock.
                desktop &&
                  showMap && {
                    paddingLeft: desktopRailInset() + Spacing.xl,
                    paddingRight: friendsRailReserve,
                  },
              ]}>
              <Card style={styles.card}>
                {/* Header row: the event DATE (or, when collapsed, the event TITLE
                    as the single compact row) on the left, and the collapse/expand
                    chevron on the right. Collapsing folds the full detail stack down
                    to just this row; expanding restores it. */}
                <View style={styles.cardHeaderRow}>
                  {cardCollapsed ? (
                    <Body
                      style={[styles.cardHeaderTitle, styles.eventTitle, mapText]}
                      numberOfLines={1}
                      ellipsizeMode="tail">
                      {focused.titles.length > 0
                        ? focused.titles.join(' · ')
                        : formatWhen(focused.when)}
                    </Body>
                  ) : (
                    <Eyebrow style={[styles.cardWhen, styles.cardHeaderTitle, mapText]}>
                      {formatWhen(focused.when)}
                    </Eyebrow>
                  )}
                  <Pressable
                    onPress={toggleCardCollapsed}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={
                      cardCollapsed ? 'Expand event details' : 'Collapse event details'
                    }
                    accessibilityState={{ expanded: !cardCollapsed }}
                    style={[styles.cardToggle, webNoOutline]}>
                    <Text style={[styles.cardToggleIcon, mapText]}>
                      {cardCollapsed ? '\u2304' : '\u2303'}
                    </Text>
                  </Pressable>
                </View>

                {/* ALL event info inline — title, description, address, and the FULL
                    attendee list. There is no separate "more detail" view: tapping
                    the card opens nothing; only an attendee row navigates (to that
                    person). Content scrolls within the card's responsive max height
                    when it's long, and a long/unbroken title (e.g. a URL) WRAPS
                    inside the width-bounded card rather than stretching it across the
                    desktop corridor. Hidden entirely while the card is collapsed. */}
                {cardCollapsed ? null : (
                  <ScrollView
                    style={[styles.cardScroll, { maxHeight: cardScrollMaxHeight }]}
                    contentContainerStyle={styles.cardBody}
                    showsVerticalScrollIndicator={false}>
                    <Body
                      style={[
                        styles.cardLine,
                        focused.titles.length > 0 ? styles.eventTitle : styles.cardPlaceholder,
                        mapText,
                        webBreakWord,
                      ]}>
                      {focused.titles.length > 0 ? focused.titles.join(' · ') : '—'}
                    </Body>
                    {focused.descriptions.length > 0 ? (
                      <Body style={[styles.cardLine, styles.description, mapText, webBreakWord]}>
                        {focused.descriptions.join(' · ').replace(/\s+/g, ' ').trim()}
                      </Body>
                    ) : null}
                    <Body style={[styles.cardLine, styles.place, mapText, webBreakWord]}>
                      {placeLabel(focused)}
                    </Body>
                    {focused.people.length > 0 ? (
                      <View style={styles.people}>
                        {focused.people.map((p) => (
                          <Pressable
                            key={p.id}
                            onPress={() => router.push(`/person/${p.id}`)}
                            accessibilityRole="button"
                            accessibilityLabel={`Open ${p.name}`}
                            style={[styles.personRow, webNoOutline]}>
                            <Avatar id={p.id} initials={p.initials} size={36} photoUri={p.photoUri} />
                            <Body style={[styles.personName, mapText]} numberOfLines={1}>
                              {p.name}
                            </Body>
                          </Pressable>
                        ))}
                      </View>
                    ) : null}
                  </ScrollView>
                )}
              </Card>
            </View>
          </View>

          <View
            style={[
              styles.scrubWrap,
              landscape && styles.scrubWrapLandscape,
              contentLeftInset != null && { paddingLeft: contentLeftInset },
            ]}>
            {n > 1 ? (
              <View style={[styles.axis, { width: trackWidth }]}>
                <Muted>{formatMeetupSliderDate(meetups[0].when)}</Muted>
                <Muted>{formatMeetupSliderDate(meetups[n - 1].when)}</Muted>
              </View>
            ) : null}
            <View style={styles.trackWrap}>
              <GestureDetector gesture={scrubberGesture}>
                <View style={[styles.track, { width: trackWidth, height: scrubHeight }]}>
                  <Animated.View
                    style={[
                      styles.thumbLabelWrap,
                      { width: THUMB_LABEL_WIDTH, top: 0 },
                      thumbLabelStyle,
                    ]}>
                    <Muted style={styles.thumbLabel}>{formatMeetupSliderDate(focused.when)}</Muted>
                  </Animated.View>
                  <Svg width={trackWidth} height={scrubHeight}>
                    <Line
                      x1={TRACK_INSET}
                      y1={scrubHeight / 2}
                      x2={trackWidth - TRACK_INSET}
                      y2={scrubHeight / 2}
                      stroke={c.border}
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                    {meetups.map((m, i) => (
                      <Circle
                        key={`${m.when}-${m.location ?? 'none'}`}
                        cx={posX(i)}
                        cy={scrubHeight / 2}
                        r={nodeRadius}
                        fill={i === idx ? c.accent : c.faintest}
                      />
                    ))}
                  </Svg>
                  <Animated.View
                    style={[
                      styles.thumb,
                      {
                        width: thumbSize,
                        height: thumbSize,
                        borderRadius: thumbSize / 2,
                        top: (scrubHeight - thumbSize) / 2,
                        backgroundColor: c.accent,
                        borderColor: c.surface,
                      },
                      thumbStyle,
                    ]}
                  />
                </View>
              </GestureDetector>
              {/* First-run hint overlays the real track (same width/inset/height),
                  so the demo handle traces the actual thumb path. Only while there
                  is a range to scrub (n > 1). Fully pointer-transparent, so it
                  never intercepts the drag. */}
              {hintMounted && n > 1 ? (
                <WhereSliderHint
                  visible={hintVisible}
                  onHidden={() => setHintMounted(false)}
                  trackWidth={trackWidth}
                  trackInset={TRACK_INSET}
                  trackHeight={scrubHeight}
                />
              ) : null}
            </View>
          </View>
        </>
      ) : meetupsLoading ? (
        // First-data window: the meet-ups (and therefore whether a calendar is
        // connected) aren't known yet. Show a spinner rather than momentarily
        // flashing the "Connect Google Calendar" CTA — a user who DOES have data
        // must never see that CTA. Falls through only once loading has settled.
        <View
          style={[styles.empty, contentLeftInset != null && { paddingLeft: contentLeftInset }]}
          accessibilityLabel="Loading places">
          <ActivityIndicator size="large" color={c.accent} />
        </View>
      ) : (
        <View style={[styles.empty, contentLeftInset != null && { paddingLeft: contentLeftInset }]}>
          <Muted style={styles.emptyText}>
            {emptyState === 'no-meetups'
              ? "No meet-ups yet — once you share calendar events with people, they'll show up here."
              : 'Connect Google Calendar to see where you\u2019ve met people.'}
          </Muted>
        </View>
      )}

      {/* Desktop-only right rail, STRICTLY viewport-driven: the city is resolved
          from the map's CENTER and the roster is every friend whose home falls in
          the visible BOUNDS — not whatever event pin was last focused. Absolutely
          positioned so it floats over the map; the scrubber already reserves its
          width (friendsRailReserve). Three fixed zones: a pinned HEADER, a single
          scrollable ROSTER (flex:1), and PINNED action buttons at the bottom that
          are always reachable without scrolling. */}
      {desktop && (viewport !== null || focusedLocationName) ? (
        <View style={[styles.friendsRail, { top: insets.top + Spacing.xxl }]}>
          {/* Theme THIS roster's scrollbar to the thin dark/translucent desktop
              style (same mechanism as the Global Search dropdown), scoped by id so
              it never falls back to the bright OS-default bar. */}
          {Platform.OS === 'web' ? <style>{friendsRailScrollbarCss(c)}</style> : null}

          {/* ZONE 1 — pinned header. City from the viewport center (neighborhoods
              roll up to the municipality); a simple "N in view" count as subtext,
              never a specific event's street address. */}
          <Eyebrow style={styles.friendsRailEyebrow}>Friends here</Eyebrow>
          <Title style={styles.friendsRailPlace} numberOfLines={1}>
            {railCityLabel ?? 'This area'}
          </Title>
          {friendsHereList.length > 0 ? (
            <Muted style={styles.friendsRailSub} numberOfLines={1}>
              {friendsHereList.length} {friendsHereList.length === 1 ? 'friend' : 'friends'} in view
            </Muted>
          ) : null}

          {/* ZONE 2 — the ONLY scrollable zone. flex:1 takes the space between the
              header and the pinned buttons; a long roster scrolls here while the
              buttons below stay put. */}
          <ScrollView
            id={FRIENDS_RAIL_SCROLL_ID}
            style={styles.friendsRailScroll}
            contentContainerStyle={styles.friendsRailScrollContent}>
            {friendsHereList.length > 0 ? (
              friendsHereSorted.map((p) => {
                const approximate = guessedIds.has(p.id);
                return (
                  <Pressable
                    key={p.id}
                    onPress={() => router.push(`/person/${p.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      approximate ? `Open ${p.name} (approximate location)` : `Open ${p.name}`
                    }
                    style={styles.friendsRailRow}>
                    <Avatar id={p.id} initials={p.initials} size={36} photoUri={p.photoUri} />
                    <Body style={styles.friendsRailName} numberOfLines={1}>
                      {p.name}
                    </Body>
                    {approximate ? (
                      <Muted style={styles.friendsRailApprox} numberOfLines={1}>
                        ~ approx.
                      </Muted>
                    ) : null}
                  </Pressable>
                );
              })
            ) : (
              <Muted style={styles.friendsRailEmpty}>
                {knownHomeCount > 0
                  ? `No friends match “${focusedCityName ?? 'this area'}” yet. Home location known for ${knownHomeCount} ${
                      knownHomeCount === 1 ? 'friend' : 'friends'
                    }.`
                  : 'No home locations known yet.'}
              </Muted>
            )}
          </ScrollView>

          {/* ZONE 3 — action buttons PINNED at the bottom of the rail, always
              visible (never require scrolling). The group action only makes sense
              with matched friends; the LinkedIn CTA is always offered. */}
          {friendsHereList.length > 0 ? (
            grouping ? (
              <View style={styles.groupConfirm}>
                <Muted style={styles.groupConfirmLabel}>
                  Tag these {friendsHereList.length}{' '}
                  {friendsHereList.length === 1 ? 'friend' : 'friends'} as living in:
                </Muted>
                <TextInput
                  value={groupDraft}
                  onChangeText={setGroupDraft}
                  placeholder="Place"
                  placeholderTextColor={styles.searchPlaceholder.color}
                  autoCapitalize="words"
                  autoCorrect={false}
                  style={styles.groupInput}
                />
                <View style={styles.groupButtons}>
                  <Pressable
                    onPress={() => setGrouping(false)}
                    accessibilityRole="button"
                    accessibilityLabel="Cancel grouping"
                    style={styles.groupCancel}>
                    <Body style={styles.groupCancelText}>Cancel</Body>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void applyGroup();
                    }}
                    disabled={groupBusy || groupDraft.trim().length === 0}
                    accessibilityRole="button"
                    accessibilityLabel="Confirm grouping"
                    style={[
                      styles.groupConfirmBtn,
                      (groupBusy || groupDraft.trim().length === 0) && styles.groupConfirmBtnDisabled,
                    ]}>
                    <Body style={styles.groupConfirmBtnText}>Group</Body>
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={openGroup}
                accessibilityRole="button"
                accessibilityLabel={
                  focusedCityName ? `Create a ${focusedCityName} circle` : 'Create an area circle'
                }
                style={styles.groupAction}>
                <Body style={styles.groupActionText} numberOfLines={1}>
                  {focusedCityName ? `Create a ${focusedCityName} circle` : 'Create an area circle'}
                </Body>
              </Pressable>
            )
          ) : null}

          {/* Enrich the in-view city/area from LinkedIn (desktop channel). Available
              whether or not there are matches, so users can always find more. Reads
              "Find friends in <CITY> on" over a LinkedIn brand mark — one tappable
              affordance. `focusedCityName` is the viewport-resolved city. */}
          <Pressable
            onPress={() => {
              void enrichWithLinkedin();
            }}
            disabled={enriching}
            accessibilityRole="button"
            accessibilityLabel={
              focusedCityName
                ? `Find friends in ${focusedCityName} on LinkedIn`
                : 'Find friends in this area on LinkedIn'
            }
            accessibilityState={{ disabled: enriching }}
            style={[styles.enrichAction, enriching && styles.enrichActionDisabled]}>
            <Body style={styles.enrichActionText} numberOfLines={1}>
              {enriching
                ? 'Finding…'
                : focusedCityName
                  ? `Find friends in ${focusedCityName} on`
                  : 'Find friends in this area on'}
            </Body>
            <View style={styles.linkedinMark}>
              <Text style={styles.linkedinInBadge}>in</Text>
              <Text style={styles.linkedinWordmark}>LinkedIn</Text>
            </View>
          </Pressable>
        </View>
      ) : null}

      {/* Mounted unconditionally, outside the branch that offers it: the soft-ask has
          to survive the re-render its own "Allow" triggers. */}
      {locationPrimingModal}
    </View>
  );
}

/**
 * Themed-scrollbar CSS for the "Friends here" roster ScrollView (WEB ONLY),
 * mirroring the desktop Global Search results dropdown (`searchResultsScrollbarCss`)
 * and the Circles board scrollers: the STANDARD `scrollbar-width` / `scrollbar-color`
 * (honored by the desktop Electron/Chromium shell + Firefox) PLUS the
 * `::-webkit-scrollbar` pseudo-elements. Token-driven — a thin, subtle `borderStrong`
 * thumb on a transparent track with a `muted` hover — scoped to this scroll
 * container by its DOM id so it follows the active light/dark palette instead of
 * rendering the bright OS-default bar.
 */
function friendsRailScrollbarCss(c: Palette): string {
  const sel = `#${FRIENDS_RAIL_SCROLL_ID}`;
  return `
${sel} {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
${sel}::-webkit-scrollbar { width: 10px; height: 10px; }
${sel}::-webkit-scrollbar-track { background: transparent; }
${sel}::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
${sel}::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
${sel}::-webkit-scrollbar-corner { background: transparent; }
`;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      paddingHorizontal: Spacing.xl,
      gap: Spacing.xs,
    },
    headline: {
      marginTop: 2,
    },
    subhead: {
      marginTop: 8,
      fontSize: 13,
    },
    // Horizontal gutter for the reconnect banner, matching the header/search
    // inset. Zero-height (padding only) when the banner renders nothing, so it
    // never adds a visible gap; the banner owns its own vertical margins.
    reauthWrap: {
      paddingHorizontal: Spacing.xl,
    },
    searchWrap: {
      paddingHorizontal: Spacing.xl,
      marginTop: Spacing.md,
      marginBottom: Spacing.md,
    },
    searchWrapLandscape: {
      marginTop: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    searchWrapDesktop: {
      maxWidth: 460,
      alignSelf: 'flex-start',
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    searchDark: {
      backgroundColor: '#E2E2E2',
      borderColor: 'rgba(0,0,0,0.12)',
    },
    searchIcon: {
      fontSize: 17,
      color: c.faint,
    },
    searchIconDark: {
      color: '#5A5A5A',
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchPlaceholderDark: {
      color: '#6E6E6E',
    },
    searchInput: {
      flex: 1,
      paddingVertical: 11,
      fontSize: 15,
      color: c.ink,
    },
    searchInputDark: {
      color: '#1D1D1D',
    },
    searchClear: {
      fontSize: 14,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    searchClearDark: {
      color: '#5A5A5A',
    },
    main: {
      flex: 1,
      minHeight: 0,
    },
    cardDock: {
      flexShrink: 0,
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xs,
    },
    cardDockOverlay: {
      position: 'absolute',
      left: 0,
      right: 0,
      // Lift the card off the bottom edge so there's a clear gap to the scrubber
      // below. Reduced ~1/3 from Spacing.xl for a tighter gap (see card.marginBottom).
      bottom: Spacing.md,
    },
    card: {
      // Bound the detail card so a long URL title can't stretch it across the
      // desktop corridor (phones are narrower than this, so it's a no-op there).
      maxWidth: EVENT_DETAIL_MAX_WIDTH,
      // Center the card horizontally over the map area (within the corridor between
      // the desktop rails). On phones the maxWidth exceeds the screen so the card
      // still fills the width and this is effectively a no-op.
      alignSelf: 'center',
      width: '100%',
      gap: 0,
      backgroundColor: withAlpha(c.surface, 0.72),
      borderRadius: Radius.xl,
      borderWidth: 0,
      // Keep the card from sitting flush against the content below it (reduced ~1/3).
      marginBottom: Spacing.md,
    },
    // Top row of the card: the date (expanded) or the single-row title (collapsed)
    // on the left, and the collapse/expand chevron pinned to the right.
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
    },
    // The header's leading text (date or collapsed title): shrink so the chevron is
    // never pushed off the row when the title is long.
    cardHeaderTitle: {
      flexShrink: 1,
    },
    cardToggle: {
      paddingHorizontal: 4,
      paddingVertical: 2,
      flexShrink: 0,
    },
    cardToggleIcon: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: '700',
      color: c.inkSecondary,
    },
    // The card's scrollable body. Its max height is applied inline (responsive to
    // the screen); `flexGrow: 0` keeps it sized to its content up to that cap so a
    // short event doesn't leave a tall empty card, while a long one scrolls.
    cardScroll: {
      flexGrow: 0,
      marginTop: 6,
    },
    cardBody: {
      gap: 6,
    },
    cardWhen: {
      // Match the rest of the card's text rather than standing out in accent.
      color: c.inkSecondary,
    },
    cardLine: {
      fontSize: 12,
      lineHeight: 16,
      marginTop: 2,
    },
    eventTitle: {
      color: c.ink,
      fontWeight: '600',
    },
    place: {
      color: c.inkSecondary,
    },
    description: {
      color: c.inkSecondary,
    },
    cardPlaceholder: {
      color: c.faint,
    },
    locationHint: {
      marginTop: 6,
      gap: 2,
    },
    locationHintBody: {
      fontSize: 11,
      lineHeight: 15,
    },
    locationHintAction: {
      color: c.accent,
      fontWeight: '600',
    },
    textShadowLight: {
      textShadowColor: 'rgba(255,255,255,0.85)',
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 3,
    },
    textShadowDark: {
      textShadowColor: 'rgba(0,0,0,0.55)',
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 3,
    },
    people: {
      marginTop: Spacing.sm,
      gap: Spacing.sm,
    },
    personRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
    },
    personName: {
      color: c.ink,
      fontWeight: '600',
      flexShrink: 1,
    },
    morePeople: {
      fontSize: 12,
      flexShrink: 0,
    },
    // ── Location-search results panel ──────────────────────────────────────
    resultsPanel: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: withAlpha(c.surface, 0.9),
      borderTopLeftRadius: Radius.xl,
      borderTopRightRadius: Radius.xl,
      paddingHorizontal: Spacing.xl,
    },
    resultsPanelContent: {
      paddingTop: Spacing.md,
      gap: Spacing.sm,
    },
    resultsTitle: {
      color: c.ink,
      fontSize: 13,
    },
    resultsMeta: {
      fontSize: 12,
    },
    peopleGroupLabel: {
      color: c.ink,
      fontSize: 12,
    },
    peopleGroupNote: {
      fontSize: 11,
      marginTop: -2,
    },
    peopleStrip: {
      gap: Spacing.md,
      paddingVertical: Spacing.xs,
      paddingRight: Spacing.md,
    },
    personChip: {
      alignItems: 'center',
      width: 56,
      gap: 4,
    },
    personChipName: {
      fontSize: 11,
      textAlign: 'center',
    },
    resultCard: {
      gap: 4,
      backgroundColor: withAlpha(c.surface, 0.72),
      borderRadius: Radius.lg,
      borderWidth: 0,
    },
    resultCardWhen: {
      color: c.inkSecondary,
    },
    resultPeopleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      marginTop: 4,
    },
    resultPersonName: {
      color: c.ink,
      fontWeight: '600',
      flexShrink: 1,
    },
    scrubWrap: {
      flexShrink: 0,
      paddingHorizontal: Spacing.xl,
      // Keep the gap above the scrubber (separating it from the card) but trim
      // the space below it so the scrubber sits closer to the bottom edge.
      paddingTop: Spacing.xl,
      paddingBottom: Spacing.sm,
    },
    scrubWrapLandscape: {
      // Reclaim vertical space in landscape so the map isn't crushed.
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xs,
    },
    trackWrap: {
      // Wraps the track so the first-run hint can overlay it with a shared
      // top-left origin (the hint is absolutely positioned within this box).
      alignSelf: 'flex-start',
    },
    track: {
      justifyContent: 'center',
    },
    thumbLabelWrap: {
      position: 'absolute',
      left: 0,
      alignItems: 'center',
    },
    thumbLabel: {
      fontSize: 11,
      textAlign: 'center',
    },
    thumb: {
      position: 'absolute',
      left: 0,
      borderWidth: 3,
    },
    axis: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: Spacing.xs,
    },
    empty: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: Spacing.xxl,
    },
    emptyText: {
      textAlign: 'center',
      fontSize: 14,
      lineHeight: 20,
    },
    // ── Desktop "Friends here" right rail ──────────────────────────────────
    friendsRail: {
      position: 'absolute',
      right: Spacing.lg,
      width: FRIENDS_RAIL_WIDTH,
      bottom: Spacing.xxl,
      // Sit above the full-bleed map (and any absolute event-card overlay) so its
      // roster rows and the pinned "Create a circle" / LinkedIn CTA buttons always
      // receive taps, rather than the map/overlay swallowing them. Below the
      // centered toasts (z 50/51), which no longer stretch over the rail.
      zIndex: 30,
      // 20% transparent (0.8 alpha) so the map reads faintly through the rail —
      // matching the syncing pill's "20% transparent" convention. withAlpha keeps
      // it theme-correct (light/dark); rail CONTENT stays fully opaque.
      backgroundColor: withAlpha(c.surface, 0.8),
      borderRadius: Radius.xl,
      borderWidth: 1,
      borderColor: c.border,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.lg,
      gap: Spacing.xs,
    },
    friendsRailEyebrow: {
      color: c.inkSecondary,
    },
    friendsRailPlace: {
      fontSize: 18,
    },
    friendsRailSub: {
      fontSize: 12,
      marginBottom: Spacing.xs,
    },
    // The single scroll column that holds the roster AND the trailing action
    // buttons. flex:1 bounds it to the rail's remaining height (below the pinned
    // header) so it scrolls as a unit instead of letting a long roster push the
    // buttons off-screen or overlap them.
    friendsRailScroll: {
      flex: 1,
    },
    friendsRailScrollContent: {
      gap: Spacing.sm,
      paddingVertical: Spacing.xs,
    },
    friendsRailRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
    },
    friendsRailName: {
      color: c.ink,
      fontWeight: '600',
      flexShrink: 1,
    },
    friendsRailApprox: {
      fontSize: 11,
      fontStyle: 'italic',
      flexShrink: 0,
      marginLeft: 'auto',
    },
    friendsRailEmpty: {
      fontSize: 13,
      lineHeight: 19,
    },
    groupAction: {
      marginTop: Spacing.sm,
      paddingVertical: 10,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      alignItems: 'center',
    },
    enrichAction: {
      marginTop: Spacing.sm,
      paddingVertical: 10,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      alignItems: 'center',
      gap: 6,
    },
    enrichActionDisabled: {
      opacity: 0.5,
    },
    enrichActionText: {
      color: c.inkSecondary,
      fontWeight: '600',
      fontSize: 13,
      textAlign: 'center',
    },
    // The LinkedIn brand mark: a brand-blue pill with the "in" badge + wordmark so
    // the control unmistakably reads as LinkedIn (sits below the "Find friends…" line).
    linkedinMark: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: LINKEDIN_BLUE,
      borderRadius: 5,
      paddingVertical: 5,
      paddingHorizontal: 10,
    },
    linkedinInBadge: {
      color: LINKEDIN_BLUE,
      backgroundColor: c.white,
      fontWeight: '800',
      fontSize: 11,
      lineHeight: 14,
      paddingHorizontal: 3,
      borderRadius: 3,
      overflow: 'hidden',
    },
    linkedinWordmark: {
      color: c.white,
      fontWeight: '700',
      fontSize: 13,
    },
    groupActionText: {
      color: c.accent,
      fontWeight: '600',
      fontSize: 13,
    },
    groupConfirm: {
      marginTop: Spacing.sm,
      gap: Spacing.sm,
    },
    groupConfirmLabel: {
      fontSize: 12,
      lineHeight: 17,
    },
    groupInput: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 12,
      paddingVertical: 9,
      fontSize: 14,
      color: c.ink,
      backgroundColor: c.surface,
    },
    groupButtons: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: Spacing.sm,
    },
    groupCancel: {
      paddingVertical: 8,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.md,
    },
    groupCancelText: {
      color: c.inkSecondary,
      fontWeight: '600',
      fontSize: 13,
    },
    groupConfirmBtn: {
      paddingVertical: 8,
      paddingHorizontal: Spacing.lg,
      borderRadius: Radius.md,
      backgroundColor: c.accent,
    },
    groupConfirmBtnDisabled: {
      opacity: 0.5,
    },
    groupConfirmBtnText: {
      color: c.surface,
      fontWeight: '700',
      fontSize: 13,
    },
  });
