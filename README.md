# Dunbar for iPhone

Keep the people who matter close.

Dunbar is a local-first app for the roughly 150 people you can actually stay close to.
It sorts them into circles and gives each circle a rhythm, so someone important does
not quietly slip away. Your messages stay on your devices.

- **Site:** [thedunbar.app](https://thedunbar.app/)
- **Mac:** [dunbar-desktop](https://github.com/therealinvoker/dunbar-desktop)
- **Importer:** [dunbar-helper](https://github.com/therealinvoker/dunbar-helper)

The iPhone app holds the circles. The Mac app reads your message history on the Mac
and passes who you talk to — how often, and when you last did — to the phone over
your own Wi-Fi. Message text is not uploaded.

## The model

Built-in circles, closest first. The limits are soft targets, and you can add your own circles.

| Circle         | Soft limit | Default rhythm                          |
| -------------- | ---------- | --------------------------------------- |
| Inner          | 5          | Weekly                                  |
| Close          | 10         | Monthly                                 |
| Friends        | 50         | Quarterly                               |
| Acquaintances  | 200        | Yearly                                  |
| Network        | —          | Holding group. No reminder rhythm.      |

Network is where unsorted imports wait. It is not drawn as a reminder ring.

Each person accumulates **touchpoints** (texts, calls, meet-ups). The **rhythm engine**
compares days-since-last-contact against the circle's interval to compute how "due" a
relationship is, then selects the day's nudges (closest circles first, most overdue first).

## Tech stack

- **Expo SDK 56** (React Native 0.85, React 19) + **expo-router** (file-based routing)
- **TypeScript** (strict)
- **SQLite** (`expo-sqlite`) + **Drizzle ORM** — local-first persistence
- **react-native-svg** — the concentric "circles" diagram
- **Newsreader** serif (`@expo-google-fonts/newsreader`) for editorial headlines
- **expo-contacts** / **expo-calendar** — on-device import sources
- **expo-notifications** — the daily nudge

There is no account and no cloud copy of your messages. A small worker at
[thedunbar.app](https://thedunbar.app/) only handles optional friend-update links.
Everything else stays on the phone, and the Mac import stays on your LAN.

## Getting started

```bash
npm install
npx expo start
```

Then press `i` (iOS simulator), `a` (Android emulator), `w` (web), or scan the QR code with
Expo Go.

### Development build (recommended)

This app uses native modules (`expo-sqlite`, `expo-contacts`, `expo-calendar`,
`expo-notifications`). Permission strings and config plugins in `app.json` only fully apply
in a **development build**:

```bash
npx expo run:ios       # or: npx expo run:android
```

The app still bundles and runs in Expo Go, but Contacts/Calendar/Notifications behave best
in a dev build.

### Friend-update links in dev (`MINT_API_SECRET`)

The friend-update ("information assistant") round-trip is gated on `MINT_API_SECRET`. In
production it's injected from the EAS environment; in dev it's empty, so a dev build composes
and sends the `https://thedunbar.app/friend-update/<token>` link but never registers the token
with the backend — the public page then shows **"Link not found."** There is a single Worker +
D1 (`dunbar-friend-updates`) and dev already targets `https://thedunbar.app`, so to make dev
links resolve, give the dev build the same secret:

```bash
cp .env.example .env.local          # .env.local is gitignored
# set MINT_API_SECRET to your EAS production value: eas env:list production
```

`app.config.js` reads `process.env.MINT_API_SECRET` (loaded from `.env.local`) into
`expo.extra.mintApiSecret`. Restart Metro (or rebuild the dev client) after changing it.

## Project structure

```
src/
  app/                      # expo-router routes
    _layout.tsx             # root stack; loads fonts + initializes the database
    index.tsx               # redirect: onboarding vs. Today (via onboarding_complete)
    onboarding/             # welcome -> connect (sources) -> review (circles)
    (tabs)/                 # today, circles, insights, settings + custom tab bar
    person/[id].tsx         # person detail (modal)
  components/               # Screen, Card, PersonCard, CirclesDiagram, TabBar, Text, ...
  constants/theme.ts        # design tokens: Colors, CircleColors, Fonts, Spacing, Radius
  data/
    types.ts                # Person, Touchpoint, Cadence, ...
    schema.ts               # Drizzle table definitions
    db.ts                   # SQLite handle + Drizzle client (null on web)
    seed.ts                 # one-time seed from mock data
    init.ts                 # createSchema + seedIfNeeded (idempotent)
    repository.ts           # all data access (the only module screens import for data)
    store.ts                # change-listener -> useSyncExternalStore reactivity
    mock.ts                 # seed source data
  hooks/use-dunbar-data.ts  # reactive hooks: usePeople, usePerson, useTodayData, ...
  lib/
    rhythm.ts               # pure rhythm math + nudge selection
    format.ts               # relative-time + initials helpers
    contacts.ts             # Contacts + Calendar import (graceful on web/denied)
    notifications.ts        # daily local-notification scheduling
```

## How the data layer works

- **`db.ts`** opens a SQLite database on native; on web it is `null` and the repository
  falls back to mock data so the app still renders in a browser.
- **`init.ts`** runs once at app start (from the root layout) to create tables and seed
  from `mock.ts`. Seeding is guarded by a `seeded` setting, so it only happens once.
- **`repository.ts`** is the single source of truth for reads/writes. Screens never touch
  the database directly — they call repository functions (`listPeople`, `getPerson`,
  `getTodayData`, `getInsights`, `addTouchpoint`, `setCircle`, `bulkAddPeople`,
  `getSetting`/`setSetting`, ...).
- **`store.ts`** subscribes to `expo-sqlite`'s change listener; the hooks in
  `use-dunbar-data.ts` re-query whenever the database changes, so quick-logs and imports
  update the UI reactively.

## Rhythm engine (`lib/rhythm.ts`)

Pure, dependency-free functions:

- `cadenceToIntervalDays`, `rhythmProgress`, `displayProgress`, `isOverdue`, `daysOverdue`
- `rhythmStatus` → `in-rhythm | approaching | due | overdue`
- `selectNudges`, `selectAlsoThisWeek`, `driftingCount`

Thresholds: a relationship becomes a **nudge** at `progress >= 0.85` and is "approaching"
from `0.5`.

## Data sources

| Source        | Status      | Notes                                                        |
| ------------- | ----------- | ------------------------------------------------------------ |
| Contacts      | ✅ Live      | Imported as Network people (`expo-contacts`)                 |
| Calendar      | ✅ Live      | Recent events matched to people → "Met up" touchpoints       |
| Mac import    | ✅ Live      | Message frequency from the Mac app, over your Wi-Fi          |
| Quick log     | ✅ Live      | Text/Call/Plan buttons record touchpoints                    |
| Apple sign-in | ⏳ Stub      | Backup/sync placeholder                                      |

> iOS cannot read iMessage or WhatsApp itself. The Mac app reads those stores on
> the computer and hands the phone a picture of who you talk to. Rhythm on the
> phone is built from that import, plus Contacts, Calendar, and manual logging.

## Scripts

```bash
npx expo start            # dev server
npx expo run:ios          # iOS development build
npx expo run:android      # Android development build
npx tsc --noEmit          # type-check
npx jest                  # test suite
npx expo export --platform ios   # validate the production bundle
```

## Publishing an OTA update

> **Always publish with `npm run publish:ota`. Never run `eas update` by hand.**

```bash
npm run publish:ota                    # publish HEAD to the production branch (iOS)
npm run publish:ota:dry                # full rehearsal, publishes nothing
npm run publish:ota -- -m "fix: ..."   # custom update message
npm run publish:ota -- --help          # all flags
```

> **Release notes cover iPhone + Desktop.** OTA publishes the same version to mobile but does **not**
> write release notes — those are generated by the desktop build and published from `dunbar-website`.
> When cutting a release, review the notes for this version so they cover both platforms. See
> [`../dunbar-desktop/release-notes/README.md`](../dunbar-desktop/release-notes/README.md). The
> publisher prints this reminder too.

### Why the wrapper exists

`eas update` and `expo export` bundle **your working tree, not the committed
HEAD**. Running them directly has caused two production incidents here: once by
nearly shipping unrelated uncommitted WIP, and once by silently reverting a
committed fix that wasn't present in the tree that got bundled.

`scripts/publish-ota.mjs` makes that impossible. It never reads your working
tree. Instead it:

1. Warns (but does not stop) if your tree is dirty or HEAD is unpushed, listing
   exactly what will be excluded.
2. Creates a throwaway **detached worktree at `HEAD`** in a temp dir and asserts
   it is clean and at the expected SHA — this is the hard gate.
3. Runs `npm ci` there, exports an **iOS and an Android** bundle, and verifies
   each: plausible size, expected marker strings present, no symbols that exist
   only in your uncommitted files.
4. Publishes from that worktree with
   `eas update --branch production --platform all --environment production --non-interactive`.
5. Removes the worktree.

Because it builds from a separate pristine checkout, you can publish safely
while holding unrelated WIP — no stashing or throwaway commits required. The
cost is a full `npm ci` plus two bundles, so a publish takes a few minutes.

`--environment production` is mandatory and hardcoded: `app.config.js` reads
`MINT_API_SECRET` from the environment, and EAS only injects it for the
production environment. Publishing without it silently ships an empty
`extra.mintApiSecret` and disables the friend-update round-trip. This is also
why the verified local bundle is rebuilt by `eas update` rather than reused —
a locally exported bundle has no access to that server-side secret.

`--platform all` means **Android and iOS**, matching every recent production
update group (`eas update:list --branch production`). `--non-interactive`
matters too: `eas update` runs its own dirty-repo check, and interactively that
check offers to commit for you with *all files included*. The wrapper's worktree
is clean, so the check is a no-op — but nothing should ever be able to commit on
your behalf.

The runtime version comes from `expo.version` at HEAD (`app.json` uses the
`appVersion` policy) and is printed before publishing. If it doesn't match the
runtime of installed builds, the update publishes successfully and reaches
nobody, so check it.

## Roadmap

- Replace the Apple sign-in stub with real OAuth + encrypted cloud backup
- Smarter rhythm inference (per-person learned cadence)
- Richer Insights and streaks
- Tests for `lib/rhythm.ts`
