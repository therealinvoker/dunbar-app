# Dunbar Roadmap

Forward-looking work that is intentionally not being built yet. Shipped work lives in git history / CHANGELOG.

## Deferred until after Google OAuth verification

### Multi-calendar + "Refresh all authed connections" (background Google re-sync)

Let users connect multiple Google calendars and keep every connection fresh
automatically, the way the on-device iPhone calendar and contacts already
re-sync.

**Why it's deferred:** it requires storing a Google **refresh token** (offline
access) on-device. Today the Google access token is used once and discarded,
which is a privacy point we make in the app and in the thedunbar.app privacy
policy, and it keeps the OAuth verification story simple. Storing a token
changes that posture and the verification justification, so this should land
**after** we're verified, alongside the next native build.

**Design decisions already made (from the 2026-07-13 questionnaire):**
- **"Refresh" is a separate action from "Add another account."** Two distinct
  affordances on the Calendar connector, not one.
- **Refresh spans all authed connections.** A single unified process re-syncs
  device calendar + contacts + all connected Google calendars, reusing the
  existing deferred + ~24h-throttled foreground chain and the background task
  (`resumeCalendarImport` / `autoSyncContacts` / `expo-background-task`), plus a
  manual "Refresh now."
- **Store a Google refresh token per account.** Request offline access at
  connect (`access_type=offline` + `prompt=consent`) so Google returns a refresh
  token; mint fresh access tokens silently for background re-sync — no repeated
  sign-in prompt.
- **Multi-account.** Track a list of connected Google accounts (email + token
  reference). "Add another Google account" runs OAuth for a new account.
  Meetings are keyed by attendee email, so per-account *meeting removal* is not
  cleanly separable — disconnect stays all-Google-calendar (with the existing
  "also remove meetings?" choice).
- **On-load = state-only.** On every launch, do only a synchronous, in-memory
  connection-state read for a snappy start; run the actual network syncs
  deferred (`InteractionManager`) and throttled in the background. Never block
  the UI or hit the network on load.
- **Connector-row UX when connected:** a menu with **Add another Google
  account**, **Refresh**, and **Disconnect**.

**Open decision (pick at build time):** refresh-token storage —
- iOS Keychain via `expo-secure-store` (best practice for a token; **new native
  module → native rebuild**), vs
- on-device SQLite, encrypted at rest by iOS Data Protection (no new module,
  OTA-safe, weaker).

**Accompanying changes required when built:**
- Update in-app privacy copy **and** the thedunbar.app privacy policy: the token
  is now stored on-device for background re-sync (remove the "used once and
  discarded" claim).
- Reflect offline access + token storage in the Google OAuth verification
  justification and demo video.

**Current behavior (context):** Google Calendar imports **only** at connect
(token discarded; no on-load/background Google re-sync). The on-device iPhone
calendar auto-syncs on foreground + via a background task. Locations for
existing Google meet-ups backfill only on **reconnect**.

## Also queued for the next native build

- **"Where" tab Phase 2 — tilt-to-landscape reveal.** The timeline UI is already
  landscape-responsive in JS; enabling it requires unlocking landscape
  orientation on the Where screen (likely `expo-screen-orientation` for
  per-screen control), which is a native config change → rebuild.
- **"Where" tab — map of actual locations.** Plot meet-up places on a map. Needs
  a native map library (`react-native-maps` or `expo-maps`) → rebuild, plus
  geocoding the free-text calendar `location` strings into coordinates (native
  `expo-location.geocodeAsync` or a geocoding API + key). The OTA-shipped
  "place indicator that filters meetups by place" is the non-map stand-in until
  then.

## Later / nice-to-have

- "Flights in calendar" heuristic to enrich travel locations in the Where tab.
- Map view for the Where timeline.
- Manual place entry for non-calendar meet-ups.
- Replace the Apple sign-in stub with real OAuth + encrypted cloud backup.
