# AGENTS.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

Tradeoff: These guidelines bias toward caution over speed. For trivial tasks, use judgment.

1. Think Before Coding
Don't assume. Don't hide confusion. Surface tradeoffs.

Before implementing:

State your assumptions explicitly. If uncertain, ask.
If multiple interpretations exist, present them - don't pick silently.
If a simpler approach exists, say so. Push back when warranted.
If something is unclear, stop. Name what's confusing. Ask.
2. Simplicity First
Minimum code that solves the problem. Nothing speculative.

No features beyond what was asked.
No abstractions for single-use code.
No "flexibility" or "configurability" that wasn't requested.
No error handling for impossible scenarios.
If you write 200 lines and it could be 50, rewrite it.
Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

3. Surgical Changes
Touch only what you must. Clean up only your own mess.

When editing existing code:

Don't "improve" adjacent code, comments, or formatting.
Don't refactor things that aren't broken.
Match existing style, even if you'd do it differently.
If you notice unrelated dead code, mention it - don't delete it.
When your changes create orphans:

Remove imports/variables/functions that YOUR changes made unused.
Don't remove pre-existing dead code unless asked.
The test: Every changed line should trace directly to the user's request.

4. Goal-Driven Execution
Define success criteria. Loop until verified.

Transform tasks into verifiable goals:

"Add validation" → "Write tests for invalid inputs, then make them pass"
"Fix the bug" → "Write a test that reproduces it, then make it pass"
"Refactor X" → "Ensure tests pass before and after"
For multi-step tasks, state a brief plan:

1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

Orientation for engineers and agents working in **dunbar-app**. Read this first, then the
cross-linked docs in [`docs/`](docs/). Be evidence-based: check the code before changing it.

Ideas, references, and inspiration (not committed work) live in [`IDEAS.md`](IDEAS.md).

## What this is

Dunbar is a **local-first** mobile app for tending friendships. It sorts the people you know into
"rhythm" circles (a runtime registry of built-ins — Inner / Close / Friends / Network — plus
user-created circles), reads how often you actually stay in touch (touchpoints from Contacts,
Calendar, manual logs, and imported message history), and surfaces a few gentle "reach out today"
nudges. Everything stays on the device; there is no always-on backend.

This same source ships three ways:

- **Native iOS/Android** — the primary target (Expo / React Native).
- **Desktop web bundle** — an Expo Web export (`npm run … expo export --platform web` → `dist/`)
  that the sibling [`../dunbar-desktop`](../dunbar-desktop) Electron app embeds in a `<webview>`
  and drives against a `sql.js` database over a synchronous IPC bridge. See that repo's `AGENTS.md`.
- **iMessage app extension** — an identity-free Conversation-Starter picker (native Swift target).
  See [`docs/imessage-extension-tech-spec.md`](docs/imessage-extension-tech-spec.md).

## Stack

- **Expo SDK 56** (React Native 0.85, React 19, React Compiler on) + **expo-router** (typed,
  file-based routing under `src/app/`).
- **TypeScript** (strict; `npx tsc --noEmit` to check).
- **Drizzle ORM** over **expo-sqlite** for local-first persistence; **sql.js** for the web/desktop
  data path (imported web-only so Metro never bundles it into the native app).
- **react-native-svg** (circles diagram), **expo-maps** (Where tab), **react-native-reanimated** +
  **gesture-handler** (swipe/pager interactions), **Newsreader** serif for editorial headlines.
- On-device import sources: **expo-contacts**, **expo-calendar**, plus LAN device-sync and
  spreadsheet/message-history importers.

## ⚠️ Expo SDK 56 (Navigation)

- `expo-router` does not use `@react-navigation/*`. Use **`expo-router/js-tabs`** for custom tab bars.
- Refer to [Expo 56 Docs](https://docs.expo.dev/versions/v56.0.0/) for unfamiliar APIs; do not guess
  based on previous versions.

## Architecture rules

1. **Data gateway.** All data access flows through `src/data/repository.ts` and its hooks in
   `src/hooks/use-dunbar-data.ts`. Do **not** import `db`, Drizzle, or `expo-sqlite` in components.
2. **Web fallback.** `src/data/db.ts` is `null` on plain web. Repository functions must tolerate
   `db === null` (return mock data from `@/data/mock`, or no-op). In the Electron desktop host,
   `Platform.OS === 'web'` uses a **real sql.js bridge** for live data — so it is not always mock,
   but repository code MUST still tolerate `db === null` for plain browser web.
3. **Pure logic stays pure.** Rhythm/scoring/merge math lives in `src/lib/*` with no I/O
   (`rhythm.ts`, `scoring.ts`, `db-merge.ts`, `import-history.ts`, …) so it is unit-testable in
   isolation and runs identically on native and web.
4. **Reactivity.** Updates go through the repository; hooks re-query via the `store.ts`
   change-listener (`bumpVersion` / `useSyncExternalStore`). Do not implement ad-hoc refetching.
5. **Styling.** Use tokens/components from `@/constants/theme` and `src/components/Text.tsx`. No
   hardcoded hex values, no raw `<Text>`.

## `src/` layout

```
src/
  app/                       # expo-router routes
    _layout.tsx              # root stack; loads fonts, inits DB, runs foreground syncs/polls
    (tabs)/                  # today, circles, where, insights, settings + custom tab bar
    onboarding/              # welcome → connect sources → review circles
    person/[id].tsx          # person detail
    friend-update/           # friend-update (info-request) response screens
  components/                # PersonCard, CirclesBoard, WhereMap, SyncSummary, dialogs, …
  constants/theme.ts         # design tokens: Light/Dark + Earthtone/Bright palettes, Fonts, Spacing
  data/                      # persistence layer (see below)
  hooks/                     # reactive hooks (use-dunbar-data.ts) + feature hooks (use-theme, …)
  lib/                       # pure logic + platform glue (see key modules below)
  typings/                   # shared ambient types
```

### Data layer (`src/data/`)

- `repository.ts` — the single read/write gateway (the only data module screens import).
- `schema.ts` — Drizzle table definitions (`people`, `touchpoints`, `circles`,
  `suppressed_identities`, `settings`, `info_requests`, `import_events`, …).
- `db.ts` — opens the SQLite handle + Drizzle client; `null` on plain web (see rule #2).
- `ddl.ts` — the raw `CREATE TABLE` DDL string. **DB changes must update BOTH `schema.ts` and the
  DDL in `ddl.ts`.** The desktop mirrors this DDL in `dunbar-desktop/lib/appdb.js` — keep them aligned.
- `migrations.ts` — additive, idempotent migrations run after the DDL (e.g. avatar-path
  normalization). Native + desktop sql.js run the same migrations.
- `init.ts` — `createSchema` + `seedIfNeeded` (idempotent, guarded by a `seeded` setting).
- `store.ts` — change-listener → `useSyncExternalStore` reactivity.
- `mock.ts` / `seed.ts` — seed data (schema changes may require a `seed.ts` update).

### Key `lib/` modules

- `rhythm.ts` — pure rhythm math + nudge selection (interval vs. days-since-contact).
- `scoring.ts` — cross-source relationship scoring.
- `db-merge.ts` — the **pure** non-destructive UNION merge behind "Sync devices" (dedupes by strong
  identity, unions suppression lists, field-merges, surfaces only circle conflicts). Dependency-free
  so it runs identically on phone and desktop.
- `sync-devices.ts` — orchestration around `db-merge`: `readLocalSnapshot`, `applyMergedSnapshot`
  (apply the merged union to the live DB), snapshot wire envelope.
- `db-handoff.ts` / `full-db-*` / `mdns-discovery.*` — LAN/QR transport for device sync
  (native/web splits).
- `paired-callhome.ts` / `paired-sync.ts` / `paired-desktop.ts` + `hooks/use-paired-call-home.ts` —
  the automatic phone↔Mac pairing loop. **Read [`docs/paired-sync.md`](docs/paired-sync.md) before
  changing any of them.** Two invariants there are load-bearing: the memo is scoped to
  (database generation × pairing) or an erased phone can push an empty DB over the Mac's good copy,
  and eight tables cross to the Mac **only** inside the full-DB push, so gating that push on
  snapshot-digest equality silently stops delivering them.
- `contacts.ts` — Contacts + Calendar import (graceful on web/denied). Import dedupes by strong
  identity (normalized phone/email) in `repository.bulkAddPeople` so sync-merged contacts aren't
  re-imported as duplicates.
- `avatar-path.ts` — avatar refs are stored **relative** (`contact-avatars/<file>`) and resolved
  against the current document dir at render (`resolveStoredPhotoUri`); absolute paths are never
  persisted (the iOS container UUID rots them). Inline thumbnails win because they survive a sync.
- `import-history.ts` — pure presentation of the Settings ▸ Import history rows; delta copy mirrors
  the desktop toast.
- `config.ts` — friend-update backend config from `expo.extra` (dormant until `MINT_API_SECRET` is
  non-empty; see the iMessage spec + `app.json`'s `friendUpdateNote`).
- `info-request*.ts` — the friend-update mint / poll / apply flow.

## Theming / dark mode

Two **orthogonal** axes, both in `src/hooks/use-theme.ts`:

1. **Light/dark appearance** — `ThemePref` = `system | light | dark` (default `system`, follows the
   OS `userInterfaceStyle: automatic`). Persisted; `useColors()` / `useIsDark()` resolve it.
2. **Named circle theme** — Earthtone ↔ Bright (default **Bright**), only swaps circle ring colors.

Palettes live in `src/constants/theme.ts` (`LightColors`, `DarkColors`, `BrightColors`,
`BrightDarkColors`). The desktop chrome reads the same tokens via a generated CSS file — see
[`docs/architecture.md`](docs/architecture.md). Dark mode has shipped; the plan doc
([`docs/implementation_plan_dark_mode.md`](docs/implementation_plan_dark_mode.md)) is historical.

## Platform branches (native vs desktop web)

Native iOS/Android and desktop web share this source, so platform-specific behavior MUST be guarded.

- **Native is the default; web is the guarded branch.** Gate desktop/web-only behavior behind
  `Platform.OS === 'web'` (or a `.web.tsx`/`.native.tsx` split). Never change the native rendering
  path when adding desktop behavior — iOS/Android must render exactly as before.
- **Touch paradigms differ.** Swipe interactions (Circles pager, friend-card swipe-to-reveal) stay
  the native default (unguarded). Desktop replacements — multi-column drag-and-drop board, hover /
  kebab (⋯) / right-click actions — render **only** under `Platform.OS === 'web'`.
- **Native-only modules must no-op/hide on web.** `expo-maps`, `expo-contacts`, `expo-calendar`,
  `expo-notifications`, `expo-background-task`/`expo-task-manager`, `expo-share-intent`, `expo-sms`
  have no web support — guard their calls and hide their UI entry points on web.
- **Web-only deps stay out of the native bundle.** `sql.js` and friends must be imported
  dynamically / web-only so Metro doesn't bundle them into the iOS/Android build.
- **Verify no mobile regression** after touching shared components (swipe UI still renders on
  native; mobile tests green).

## Testing

- **Jest** (`jest-expo` preset). Run `npm test` (or `npx jest`). Config + the `@/…` → `src/…` alias
  live in `package.json`.
- Tests are **co-located** as `*.test.ts` / `*.test.tsx` next to the code they cover. Most coverage
  is pure unit tests of `lib/` and `data/` logic; component tests use `react-test-renderer`.
- Prefer testing pure functions directly; keep new logic in `lib/` so it stays testable without a DB.

## Verification (before declaring a task complete)

```bash
npx tsc --noEmit
npx expo export --platform ios --output-dir /tmp/dunbar-export   # validate the production bundle
npm test
```

## Branching & sync

Keep branches short-lived and integrate often. A long-lived catch-all branch that accumulates
unrelated features while `main` moves is how you end up reconciling a scary divergent merge.

- **Sync before you start.** `git fetch && git switch main && git pull --ff-only`, then branch off a
  fresh `main`.
- **One feature, one branch, one merge.** Name the branch for the work (`feat/whatsapp-send`), not a
  catch-all. Don't pile unrelated features onto the same branch.
- **Commit in small scoped commits as each piece lands.** Don't let a large uncommitted stack sit in
  the working tree while `main` advances underneath you.
- **Re-integrate `main` frequently** (`git merge main` / `git rebase main`) so conflicts stay tiny.
- **Merge with `--no-ff` and push promptly** when done, so `origin` is the shared truth other
  sessions/agents build on.
- **Parallelize with `git worktree`, not a shared tree.** Multiple agents editing one working tree
  race; give each task its own worktree (as `publish:ota` and the EAS build flow already do).
- **Don't commit generated artifacts.** `dist/` is gitignored and regenerated — re-export it once at
  the end of a branch, not per change.
- **Cross-repo changes land together.** A change that spans this repo and `../dunbar-desktop` should
  be committed/merged in lockstep so the embedded `dist/` and the shell stay in sync.

## Release process

**Version source of truth: `app.json` `expo.version`** (currently `1.5.0`). Both mobile and desktop
ride one unified, monotonic version line — the desktop derives its version from this file. See
[`docs/architecture.md`](docs/architecture.md) and
[`../dunbar-desktop/docs/versioning.md`](../dunbar-desktop/docs/versioning.md). `runtimeVersion` is a
PINNED LITERAL (currently `1.5.0`), deliberately decoupled from `expo.version` — it moves only when a
native build ships, at which point it is set to match. The 1.5.0 native build is one of those
moments: it re-aligned the two after a long run at runtime `1.3.1`.

### Version sync (app ↔ desktop)

`expo.version` is the single source of truth; desktop **derives** its version from it (gated by
`../dunbar-desktop/scripts/sync-version.mjs`). Two update paths read it differently and conflict
*between* native builds:

- **Mobile OTA (EAS Update) matches on RUNTIME version**, which is the pinned `runtimeVersion` literal
  — NOT `expo.version`. Because the two are decoupled, bumping `expo.version` does **not** change the
  runtime and does **not** strand devices; installed builds keep receiving OTAs. Moving
  `runtimeVersion` is what strands them, so change it only alongside a native build.
- **Desktop `electron-updater` needs a STRICTLY INCREASING version** to auto-notify existing users,
  and it reads the derived `expo.version` — so a desktop release requires bumping `expo.version`.
- **Policy:** bump `expo.version` freely to cut a desktop release; that is the intended use of the
  decoupling. Ship JS-only mobile changes via OTA at the current pinned runtime. Keep `runtimeVersion`
  untouched until a native build ships, then move both together.

#### Moving `runtimeVersion` strands the old binary — how to cover the gap

Bumping `runtimeVersion` does **not** break installed apps, but it does stop them receiving anything
new: EAS Update serves a device the newest update on its channel's branch **whose runtime matches
the device's**, so once the tree says `1.5.0`, `npm run publish:ota` produces `1.5.0` updates that no
`1.3.1` device will ever see. Those devices keep running the last `1.3.1` update, indefinitely.

The channel is **not** the problem, and cannot be: `production` maps unconditionally to the
`production` branch, and both the old and new binaries bake in that same channel. Old and new
runtimes coexist on one branch; the runtime is what partitions them.

So the old runtime CAN keep receiving OTAs during the transition, because
`scripts/publish-ota.mjs` reads `expo.runtimeVersion` from **committed HEAD**, not from your working
tree. Publish a fix for the old binary from a commit that still pins `1.3.1` — the
`ota/fix-forward-1.3.1-safe` branch exists for exactly this — and it targets `1.3.1`. Publish from
`main` after the bump and it targets `1.5.0`. Same command, same branch, same channel; the runtime
follows the commit. Keep the `1.3.1` line alive until App Store adoption of the new binary is high
enough, then let it go.

Full policy + current snapshot:
[`../dunbar-desktop/docs/versioning.md`](../dunbar-desktop/docs/versioning.md) ▸ "OTA runtime vs
desktop auto-update".

### OTA updates

- **Never run `eas update` or `expo export` to publish.** They bundle the **working tree, not
  committed HEAD** — this has caused two production incidents. The only sanctioned path:
  ```bash
  npm run publish:ota          # publishes HEAD; add --dry-run to rehearse
  ```
  `scripts/publish-ota.mjs` builds from a throwaway detached worktree at `HEAD`, so uncommitted WIP
  can never reach production and you needn't stash/commit first. See the README's "Publishing an OTA
  update" section.
- **Do not override `--branch` / `--platform` / `--environment`.** They are hardcoded to
  `production` / `all` / `production` on purpose. `app.config.js` needs the production environment
  for `MINT_API_SECRET` injection, and `--platform all` (Android **and** iOS) matches how production
  updates are actually published (verify with `eas update:list --branch production`).
- **Production OTAs go to both platforms.** Publishing iOS-only silently strands Android users.
- **Never add a package that ships native code and publish it by OTA.** An OTA carries JavaScript
  only; the native side is frozen at the installed build, which is what `runtimeVersion` pins. This
  is not a soft failure — an Expo module binds via `requireNativeModule(...)` at module scope, and
  Metro turns a module-evaluation throw into `ErrorUtils.reportFatalError` **without rethrowing**, so
  your own `try`/`catch` cannot catch it and the app takes a fatal. Shipping `expo-store-review` this
  way crashed the Today tab on the 1.3.1 OTA. `npm run publish:ota` now aborts on this: it scans each
  exported bundle for native-module names whose package is not linked in `ios/Podfile.lock`
  (`scripts/lib/native-safety.mjs`). The check needs a local `ios/` prebuild; without one it warns
  and skips rather than passing silently.

### Native builds

**`expo-store-review` is pinned EXACTLY, not with `~`.** `package.json` says `"56.0.3"`, and the
missing caret/tilde is deliberate — do not "fix" it, and do not re-run `npx expo install
expo-store-review`, which will happily resolve `56.0.4` again. `56.0.4` (published 2026-08-17) rewrote
`StoreReviewModule.swift` to use `SceneGeometry`, a type that does not exist in the
`expo-modules-core` this SDK pins (`56.0.17`), so the pod fails to compile with `cannot find
'SceneGeometry' in scope` and takes the whole iOS build down. `~56.0.3` does NOT protect you: it
permits `56.0.4`. Revisit only when `expo-modules-core` moves.

Native releases go through EAS with the **`production`** profile → TestFlight (`eas.json`;
`appVersionSource: "remote"` auto-increments `buildNumber`, so only bump `expo.version` in
`app.json`). A new native build is required for anything not OTA-able (new native modules/targets,
`app.json` native config, SDK bumps).

### Release notes (iPhone + Desktop)

Customer-facing release notes cover **both platforms** and live in
[`../dunbar-desktop/release-notes/README.md`](../dunbar-desktop/release-notes/README.md). One version
line ships to iPhone and Desktop, so a release's notes describe that version wherever it landed. The
public page at https://thedunbar.app/releases shows **iPhone** / **Desktop** badges per release and
flags platform-specific items.

- **The desktop build writes the notes.** `predist:mac` runs `gen-release-notes.mjs`, which auto-drafts
  from conventional commits across **both** repos (dunbar-app → `iphone`, dunbar-desktop → `desktop`;
  a change in both → shared) and upserts the current version into
  `../dunbar-website/public/releases.json`. Curate `../dunbar-desktop/release-notes/<version>.md`
  (which wins over auto-draft) for real releases, then **commit + deploy `dunbar-website`** to publish.
- **When cutting a release (either platform), review the notes for this version** and make sure they
  cover iPhone + Desktop: platform badges are correct and any platform-specific highlights are tagged
  (`- new(iphone): …` / `- fixed(desktop): …`, or a `## Fixed (Desktop)` section). `npm run publish:ota`
  ships the same version to mobile but does **not** generate notes — it prints a reminder to do this.

## Cloudflare / D1 (dunbar-website)

- **npm 403 is a red herring.** `npx wrangler …` fails only because the corp registry blocks
  *downloading* wrangler; it is already cached, so prefix with `--offline` to skip the download.
- **Apply D1 migrations from the CLI** (from `dunbar-website/`):
  ```bash
  npx --offline wrangler d1 execute dunbar-friend-updates --remote --yes \
    --command "ALTER TABLE requests ADD COLUMN <col> <type>;"
  ```
  Use `--remote` for production D1 (`24960688-6b2e-436e-aca4-802f583a0bba`); omit for local dev.
  Verify with `PRAGMA table_info(requests);`.

## Stubs (do not "fix")

- **Apple Authentication** is intentionally stubbed. Do not implement unless explicitly asked with
  provided credentials. (Gmail was removed — the app is Google Calendar + contacts only; do not
  re-add Gmail.)

## More docs

- [`docs/architecture.md`](docs/architecture.md) — end-to-end overview: data layer, device sync,
  desktop embedding, versioning.
- [`docs/paired-sync.md`](docs/paired-sync.md) — the phone↔Mac pairing + sync subsystem: discovery,
  the three endpoints, what rides the snapshot versus only the full-DB push, and the three shipped
  invariants (including the one whose failure mode is silent data loss on the Mac).
- [`docs/imessage-extension-tech-spec.md`](docs/imessage-extension-tech-spec.md) — iMessage target
  (v1 shipped + the retained friend-update design).
- [`docs/diagnostics.md`](docs/diagnostics.md) — opt-out-able crash/error reporting
  (`@sentry/react-native`): the four gates, the scrubbing rules, what must be configured to arm it
  (native build BEFORE the DSN), and the OTA source-map upload that is documented but not automated.
- [`docs/implementation_plan_dark_mode.md`](docs/implementation_plan_dark_mode.md) — historical dark
  mode plan (shipped).
