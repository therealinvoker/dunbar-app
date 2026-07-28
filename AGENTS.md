# AGENTS.md

## ⚠️ Expo SDK 56 (Navigation)
- `expo-router` does not use `@react-navigation/*`. Use **`expo-router/js-tabs`** for custom tab bars.
- Refer to [Expo 56 Docs](https://docs.expo.dev/versions/v56.0.0/) for unfamiliar APIs; do not guess based on previous versions.

## Architecture Rules
1.  **Data Gateway:** All data access must flow through `src/data/repository.ts` and its associated hooks in `src/hooks/use-dunbar-data.ts`. Do **not** import `db`, Drizzle, or `expo-sqlite` in components.
2.  **Web Fallback:** `src/data/db.ts` is null on web. All repository functions must handle `db === null` by returning mock data (from `@/data/mock`) or a no-op. 
3.  **Rhythm Logic:** Pure math/logic for calculations must stay in `src/lib/rhythm.ts`. No I/O allowed there.
4.  **Reactivity:** Updates go through the repository; state updates occur via the `store_v` mechanism in `store.ts`. Do not implement ad-hoc refetching.
5.  **Styling:** Use defined colors and spacing from `@/constants/theme`. No hardcoded hex values or raw `<Text>` tags (use components in `src/components/Text.tsx`).

## Platform branches (native vs desktop web)
This codebase now ships a **desktop app** (`../dunbar-desktop`, an Electron shell that loads the Expo Web bundle of this app). Native iOS/Android and desktop web share the same source, so platform-specific behavior MUST be guarded.

- **Native is the default; web is the guarded branch.** Gate any desktop/web-only behavior behind `Platform.OS === 'web'` (or a `.web.tsx`/`.native.tsx` file split). Never change the native rendering path when adding desktop behavior — iOS/Android must render exactly as before.
- **Touch paradigms differ.** The **swipe** interactions (Circles horizontal pager, friend-card swipe-to-reveal) remain the **native default (unguarded)**. Desktop replacements — multi-column circle board + drag-and-drop, and hover / kebab (⋯) / right-click card actions — render **only** under `Platform.OS === 'web'`. Do not remove or restyle the native swipe UI to add the desktop one; branch instead.
- **Native-only modules must no-op/hide on web.** `expo-maps` (Where tab), `expo-contacts`, `expo-calendar`, `expo-notifications`, `expo-background-task`/`expo-task-manager`, `expo-share-intent`, `expo-sms` have no web support — guard their calls and hide their UI entry points on web rather than letting them throw.
- **Web-only deps stay out of the native bundle.** Packages used only for the web/desktop data path (e.g. `sql.js`) must be imported **dynamically / web-only** so Metro does not bundle them into the iOS/Android build.
- **`db.ts` nuance (updates Architecture Rule #2):** in the Electron desktop host, `Platform.OS === 'web'` uses a **real sql.js bridge** for live data — it is not always mock. Plain browser web (no host) still falls back to mock, so repository code MUST continue to tolerate `db === null`.
- **Verify no mobile regression.** After any change touching shared components, confirm the native path is unchanged (swipe components still render on native) and mobile tests stay green.

## Development Workflow
- **New Features:** 
    - Routes: `src/app/`
    - Data Logic: `src/data/repository.ts` & `src/hooks/use-dunbar-data.ts`
    - DB Changes: Update both `src/data/schema.ts` and the DDL string in `src/data/db.ts`.
- **Sync:** Updates to schema require corresponding updates in `src/data/seed.ts`.

## Verification (Mandatory)
Run these before declaring a task complete:
```bash
npx tsc --noEmit
npx expo export --platform ios --output-dir /tmp/dunbar-export
```

## Publishing / OTA
- **Never run `eas update` or `expo export` to publish.** They bundle the **working tree, not committed HEAD** — this has caused two production incidents (nearly shipping unrelated WIP; silently reverting a committed fix). The only sanctioned path is:
  ```bash
  npm run publish:ota          # publishes HEAD; add --dry-run to rehearse
  ```
  `scripts/publish-ota.mjs` builds from a throwaway detached worktree at `HEAD`, so uncommitted WIP in the checkout can never reach production, and you do **not** need to stash or commit before publishing. See the README's "Publishing an OTA update" section.
- **Do not override `--branch` / `--platform` / `--environment`.** They are hardcoded to `production` / `all` / `production` on purpose. `app.config.js` needs the production environment for `MINT_API_SECRET` to be injected, and `--platform all` (Android **and** iOS) matches how production updates are actually published — verify with `eas update:list --branch production`, where every recent group reports `platforms: "android, ios"`.
- **Production OTAs go to both platforms.** An earlier version of this file claimed iOS-only; that was stale and caused a guard bug that would have silently stranded Android users. Publishing iOS-only leaves Android on an older update with no error anywhere.

## Cloudflare / D1 (dunbar-website)
- **npm 403 is a red herring.** `npx wrangler ...` fails only because the corp registry (`artifactory.hootops.com`) blocks *downloading* wrangler. Wrangler `4.111.0` is already cached, so prefix with `--offline` to skip the download — it still reaches the Cloudflare API normally.
- **Apply D1 migrations from the CLI** (no dashboard needed) from `dunbar-website/`:
  ```bash
  npx --offline wrangler d1 execute dunbar-friend-updates --remote --yes \
    --command "ALTER TABLE requests ADD COLUMN <col> <type>;"
  ```
  Use `--remote` to hit production D1 (`24960688-6b2e-436e-aca4-802f583a0bba`); omit it for the local dev DB. Verify with `PRAGMA table_info(requests);`. Auth uses the existing wrangler OAuth login (`~/Library/Preferences/.wrangler/config/default.toml`).

## Stubs (DO NOT ATTEMPT TO FIX)
- **Apple Authentication:** Intentionally stubbed. Do not attempt to implement unless explicitly asked by the user with provided credentials. (Gmail was removed — the app is Google Calendar + contacts only; do not re-add Gmail.)
