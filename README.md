# Dunbar

Keep the people who matter, close.

Dunbar is a local-first mobile app for tending friendships. Built on Robin Dunbar's
research that we can hold ~150 stable relationships, it sorts everyone you know into
four "rhythm" circles, reads how often you actually stay in touch, and surfaces a few
gentle "reach out today" nudges — no badges, no guilt, just a quiet prompt.

Everything stays on your device.

## The model

People are sorted into four circles, each with a target rhythm:

| Circle  | Limit | Rhythm     |
| ------- | ----- | ---------- |
| Inner   | 5     | Weekly     |
| Close   | 15    | Monthly    |
| Friends | 50    | Quarterly  |
| Network | 150   | Yearly     |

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

There is **no backend**. Data never leaves the device. Optional cloud backup / sign-in is
intentionally left as a stub.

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
| Quick log     | ✅ Live      | Text/Call/Plan buttons record touchpoints                    |
| Gmail         | ⏳ Stub      | No OAuth credentials; shows "Soon"                           |
| Apple sign-in | ⏳ Stub      | Backup/sync placeholder                                      |

> iOS cannot read iMessage/SMS or WhatsApp content, so rhythm is built from Contacts,
> Calendar, and manual logging.

## Scripts

```bash
npx expo start            # dev server
npx expo run:ios          # iOS development build
npx expo run:android      # Android development build
npx tsc --noEmit          # type-check
npx expo export --platform ios   # validate the production bundle
```

## Roadmap

- Replace the Gmail/Apple stubs with real OAuth + encrypted cloud backup
- Smarter rhythm inference (per-person learned cadence)
- Richer Insights and streaks
- Tests for `lib/rhythm.ts`
