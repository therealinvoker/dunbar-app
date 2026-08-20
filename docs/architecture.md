# Architecture overview

A concise map of how **dunbar-app** fits together and how it relates to the sibling
[`../dunbar-desktop`](../../dunbar-desktop) Electron app. For conventions and rules, start with the
repo-root [`AGENTS.md`](../AGENTS.md).

## Shapes of the app

One TypeScript/React-Native codebase, three delivery shapes:

| Shape | How it runs | Data backend |
| --- | --- | --- |
| Native iOS/Android | Expo / React Native | `expo-sqlite` + Drizzle (`src/data/db.ts`) |
| Desktop web | Expo Web export (`dist/`) embedded in an Electron `<webview>` | `sql.js` in the Electron main process, via a synchronous IPC bridge |
| iMessage extension | Native Swift target (identity-free Conversation-Starter picker) | none at runtime (build-time JSON resource) |

Platform-specific behavior is guarded (`Platform.OS === 'web'` or `.web.tsx`/`.native.tsx`); native
is the default path. See the "Platform branches" section of [`AGENTS.md`](../AGENTS.md).

## Data layer

- **Gateway:** everything reads/writes through `src/data/repository.ts` (and the reactive hooks in
  `src/hooks/use-dunbar-data.ts`). Screens never touch the DB directly.
- **Schema:** defined twice on purpose — as Drizzle tables in `src/data/schema.ts` and as raw DDL in
  `src/data/ddl.ts`. A schema change must update **both**. Additive, idempotent migrations live in
  `src/data/migrations.ts` and run after the DDL on native and on the desktop sql.js host.
- **Reactivity:** `src/data/store.ts` bumps a version on writes; hooks re-query via
  `useSyncExternalStore`.
- **Web tolerance:** `db` is `null` on plain browser web, so repository functions degrade to mock
  data. Inside the Electron host, the same web build talks to a real sql.js DB (not mock).

## Device sync (QR / LAN)

Bidirectional, non-destructive, over the local network:

1. `src/lib/db-merge.ts` is the **pure** engine: given a local snapshot and a peer snapshot it
   computes the UNION — deduping people by strong identity (normalized phone/email, source-scoped
   composite, deterministic id), unioning suppression lists, field-merging, and surfacing **only**
   circle conflicts for the user to resolve. It is dependency-free so it runs identically on the
   phone and inside the desktop app view.
2. `src/lib/sync-devices.ts` wraps that engine with live-DB reads/writes: `readLocalSnapshot`,
   the versioned wire envelope, and `applyMergedSnapshot` (apply the merged union to the DB).
3. Transport (LAN server, QR deep link, mDNS discovery, converge hand-back) lives in
   `db-handoff.ts` / `full-db-*.ts` / `mdns-discovery.*.ts` on the phone, and in the desktop shell.

Once the user keeps the devices **paired**, this runs automatically on every foreground rather than
per-QR-scan, with a digest probe in front of it and a durable outbound push behind it. That loop —
and the invariants it rests on, one of which prevents silent data loss on the Mac — is documented in
[`paired-sync.md`](paired-sync.md).

Because the merge is deterministic, applying the same merged snapshot on both devices converges them
to an identical database. On the phone the flow advances **optimistically** ("Keep these choices" →
immediate summary, deferred write); the desktop shows progress + a completion toast and backs up the
phone's snapshot before hydrating. The desktop side of this contract is documented in
[`../dunbar-desktop/AGENTS.md`](../../dunbar-desktop/AGENTS.md).

## Desktop embedding

The desktop app does **not** reimplement the UI. It:

- serves this repo's Expo Web export (`dist/`) from a loopback HTTP server and loads it in a
  `<webview>`;
- injects a synchronous `sql.js` client (`window.__DUNBAR_SQLJS_CLIENT__`) that proxies every query
  to a `sql.js` database in the Electron main process — satisfying the repository's synchronous
  surface with no async rewrite;
- keeps its DDL in `dunbar-desktop/lib/appdb.js` a faithful mirror of `src/data/ddl.ts` +
  `src/data/migrations.ts`. **If you change the phone schema, mirror it there.**

The desktop chrome (window frame, overlays) follows the OS color scheme via `prefers-color-scheme`
using tokens generated from `src/constants/theme.ts`; the embedded app view follows the app's own
in-app theme preference.

## Versioning

Mobile and desktop share **one monotonic version line**. The single source of truth is
`app.json` → `expo.version` (currently `1.3.1`); `runtimeVersion` uses the `appVersion` policy so
the OTA runtime tracks it. The desktop derives and verifies its `package.json` version from this
file at build time. Full detail: [`../dunbar-desktop/docs/versioning.md`](../../dunbar-desktop/docs/versioning.md).

## Friend-update backend (dormant)

The "information assistant" round-trip (`src/lib/info-request*.ts`, `src/lib/config.ts`) stays
dormant until `MINT_API_SECRET` (from `expo.extra`) is non-empty. While empty, the app composes and
sends friend-update links and tracks requests locally but makes no server calls. See
[`imessage-extension-tech-spec.md`](imessage-extension-tech-spec.md) for the full contract.

## Release

See [`AGENTS.md` → Release process](../AGENTS.md#release-process): OTA via `npm run publish:ota`
(never raw `eas update`/`expo export`), native via EAS `production` → TestFlight.
