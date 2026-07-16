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
- **iOS only for now.** When publishing OTA updates (`eas update`), publish to iOS only. Do **not** run Android OTA publishes until this note is removed.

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
