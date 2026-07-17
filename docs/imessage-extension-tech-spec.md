# iMessage App Extension — Technical Spec (Friend-Update Link)

**Status:** Draft for review · **Target release:** native `1.2.0` (current app is `1.1.0`) · **Not OTA-able** (new native target).

---

## 1. Executive summary

Add Dunbar to the iOS Messages **"+" app drawer** as an **interactive iMessage app**. Inside a
Messages conversation the user taps Dunbar, which **mints a "request updated info" friend-update
link and inserts it into the conversation as a message bubble** the user then sends. This is a new
*entry point* on top of the friend-update / info-request system already shipping in the app
(`src/lib/info-request*.ts`, the `info_requests` table, and the Cloudflare Worker at
`dunbar-website`). No new server contract is required — the extension reuses the existing
`POST /api/friend-update/mint` endpoint and the existing foreground poll picks up answers.

The dominant design constraint is **recipient identity**: an iMessage extension
(`MSMessagesAppViewController`) runs in a **separate process** from the RN app and iOS only exposes
**opaque per-app participant UUIDs** (`MSConversation.localParticipantIdentifier` /
`remoteParticipantIdentifiers`) — never the recipient's name or phone. So the extension **cannot**
pre-attach the request to a known contact the way the in-app Assistant does. We therefore mint an
**"unattached" link**; when the friend fills it in they supply their own name, and the answer lands
a new/updated contact into the **"New and Updated"** intake circle — reusing the existing
`applyInfoRequestAnswer` → `infoUpdatedAt`/`enteredNewAt` machinery (with one deliberate extension:
answer application must be able to *create* a person, not just update one).

Because the Messages target must be written in **native Swift/SwiftUI** (React-Native-in-extension
is not a reliable path for `messages` targets — see §9), the recommended tooling is
**`@bacons/apple-targets`** with a hand-written `MSMessagesAppViewController`.

---

## 2. How the existing friend-update flow works (investigation findings)

Read from the repo so the extension reuses — never forks — the live contract.

### 2.1 Mint (app → Worker)
- `mintInfoRequest()` in `src/lib/info-request-sync.ts` POSTs to
  `${FRIEND_UPDATE_BASE_URL}/api/friend-update/mint` with header **`X-Dunbar-Secret: <MINT_API_SECRET>`**
  and JSON body `{ token, ownerRef, requesterName, firstName?, knownName?, fields, expiresAt, test? }`.
- `expiresAt` is **epoch ms** (Worker also accepts an ISO string). TTL is
  `INFO_REQUEST_TTL_MS = 60 days` (`src/lib/info-request.ts`).
- Token: `generateFriendUpdateToken()` → 24 base62 chars (crypto random, `Math.random` fallback).
  Public link: `buildFriendUpdateUrl(token)` → `${FRIEND_UPDATE_BASE_URL}/friend-update/<token>`.
- The mint is **best-effort**: `isFriendUpdateBackendConfigured()` gates it on a non-empty
  `MINT_API_SECRET`; it swallows all errors so a send is never blocked.

### 2.2 Worker contract (`dunbar-website/src/index.js`, `src/shared.js`)
- `POST /api/friend-update/mint` — **app-only** (secret). Validates: `token` matches
  `^[A-Za-z0-9_-]{16,256}$`; `ownerRef` non-empty ≤256; **`requesterName` non-empty ≤200 (required)**;
  `firstName?` ≤200; **`knownName?` optional** (≤200, stored as NULL when empty — `normalizeName`);
  `fields` a non-empty subset of `['mailing_address','birthday','email','phone']`;
  `expiresAt` finite and in the future. Soft rate limit: **10/min per `ownerRef`, 20/min per IP**.
  Returns `201 { ok, token, fields, expiresAt (ISO), url }`.
- `GET /api/friend-update/:token` — **public** — the form reads requested fields + `knownName`.
- `POST /api/friend-update/:token` — **public** — the friend submits `answers`, plus an
  **always-allowed `name`** extra (their own name), independent of the requested fields.
- `GET /api/friend-update/:token/answer` — **app-only** — `{ status:'pending' }` or
  `{ status:'received', answers, submittedAt }`.
- `POST /api/friend-update/:token/purge` — **app-only** — delete after apply.

**Key takeaway:** `knownName` is already optional server-side, so an **unattached mint is valid
today** with no Worker change. `requesterName` (the user's display name) is the only required
human field.

### 2.3 Local tracking + poll (RN app)
- `createInfoRequest()` (`src/data/repository.ts`) inserts an `info_requests` row
  (`schema.ts`): `id, personId (NOT NULL), token (unique), fieldsJson, medium ('text'|'email'),
  status ('pending'|'received'), sentAt, expiresAt, receivedAt?, answerJson?`.
- `pullInfoRequestAnswers()` (`src/lib/info-request-sync.ts`) runs on every foreground
  (`src/app/_layout.tsx`, self-throttled 3 min): for each `status:'pending'` row it GETs `/answer`,
  and on `received` calls `applyInfoRequestAnswer(req.id, answers)` then `purge`.
- `applyInfoRequestAnswer()` **updates an existing `people` row**: fills empty fields
  non-destructively, optionally renames from the answered `name`
  (`infoAnswerNameUpdate`), and stamps placement via `infoAnswerPlacementPatch` — an intake `'new'`
  person is re-stamped (`enteredNewAt`), an already-sorted person keeps their circle and just gets a
  fresh `infoUpdatedAt`. `src/lib/new-and-updated.ts` then surfaces them in **"New and Updated"** for
  a 7-day window (`INTAKE_CIRCLE_KEY = 'new'`).

> **⚠️ Gap for unattached links:** `applyInfoRequestAnswer` **never creates a person** and
> `info_requests.personId` is **NOT NULL**. The unattached flow needs a create-on-answer path
> (§5). This is the single most important implementation change.

### 2.4 Identity + copy inputs the extension needs
- User display name: `getUserDisplayName()` / `useUserDisplayName()` (`user_display_name` setting).
  First name via `firstNameOf()` (`src/lib/broadcast.ts`).
- `ownerRef`: `getOrCreateAnonId()` (`src/lib/analytics.ts`, `anon_id` setting) — used for mint
  rate-limiting and grouping.
- Message copy: `buildInfoRequestMessage({ userName, fields, link })`
  (`src/lib/info-request.ts`) — but note it **bakes in a `{firstname}` token** that the in-app send
  loop personalizes per recipient. **The extension has no recipient name**, so it must use a
  *variant* template with no `{firstname}` (see §6).

---

## 3. Reference: the Share extension we just added (lessons to reuse)

- The Share target is configured via the **`expo-share-intent`** config plugin in `app.json`
  (`iosShareExtensionName: "Dunbar Share"`, `iosAppGroupIdentifier: "group.com.dunbarapp.mobile"`).
- **`ios/` is not committed** (`git ls-files ios` is empty) — this is Continuous Native Generation
  (CNG). Native targets exist *only* as config-plugin output produced by `expo prebuild` / EAS.
  ⇒ The iMessage target must likewise be expressed as config-plugin + committed source (a
  `/targets` dir), never as hand-edited `ios/` files.
- **App Group id to reuse:** **`group.com.dunbarapp.mobile`** (already provisioned for the app +
  Share extension).
- **Lessons from the Share extension's rollout** (from git history):
  - `26ee0c1` "give the iOS share extension a **distinct Xcode target name** to fix provisioning" —
    a target named the same as the app (`Dunbar`) collided. **Do NOT name the iMessage target
    "Dunbar".**
  - `95453d0` needed a `+native-intent` interception fix for deep links — a reminder that
    extension↔app hand-off needs explicit wiring, not assumptions.
  - App-Group provisioning had to be assigned to the App IDs in the Apple portal + credentials
    regenerated interactively via EAS.

---

## 4. Tooling recommendation

**Recommendation: `@bacons/apple-targets`** (`npx create-target imessage`), writing the extension
UI in **native Swift/SwiftUI**.

| | `@bacons/apple-targets` (recommended) | `csark0812/expo-targets` |
|---|---|---|
| `messages` support | Yes. `imessage` type = `com.apple.message-payload-provider`, **`hasNoTemplate: true`** → you write the Swift `MSMessagesAppViewController` (exactly what a messages target requires). | Yes (`type: "messages"`), and it advertises **RN-in-messages** ("full support"). |
| Maturity / ecosystem | Evan Bacon; widely used across the Expo ecosystem for widgets/clips/extensions; battle-tested config-plugin project patching. | Newer, smaller adoption; RN-in-messages is an unusual claim (bridging `RCTRootView` into `MSMessagesAppViewController`). |
| Fit with our constraint | Perfect — we *want* to write Swift for the messages target. | Its headline advantage (RN UI) is the risky path we're explicitly avoiding (§9). |
| Coexistence with `expo-share-intent` | Both are config plugins that patch the Xcode project at prebuild; different targets, generally fine — **verify no target-name / entitlement clashes** (see risks). | Same coexistence concern, plus a less-proven patcher. |

Rationale: for a `messages` target the reliable, Apple-blessed implementation is a native
`MSMessagesAppViewController`. `@bacons/apple-targets` gives us that structure (via
`expo-target.config.js` + a `/targets/imessage` Swift dir) without pulling in a fragile RN bridge,
and it is the more mature tool. `csark0812`'s RN-in-messages support is the reason *not* to pick it
here — see §9.

> **DECISION 1 (tooling):** `@bacons/apple-targets` + native Swift. *(Recommended.)*

---

## 5. Architecture — how the Swift extension mints a link

### 5.1 Options

**(a) Extension mints directly** — the Swift extension reads `MINT_API_SECRET`, `requesterName`,
`ownerRef`, `FRIEND_UPDATE_BASE_URL`, default `fields`, and `TTL` from the App Group container,
generates a token, and POSTs to `/api/friend-update/mint` itself; then writes the minted
token+metadata back to the App Group "pending mints" list for the RN app to import.

**(b) App pre-mints a pool** — the RN app mints N links ahead of time into App Group storage; the
extension just **pops one** (zero network in the extension) and marks it used.

### 5.2 Recommendation: **(a) direct mint**, with an optional pre-minted fallback

Choose **(a)**. Rationale:
- **Correctness.** A token is registered server-side *at the moment it's used*, so the link the user
  sends is guaranteed live and single-use. Option (b) risks: pool **exhaustion** (extension hits a
  dead end with no way to mint more), **TTL burn** (pre-minted tokens age toward their 60-day expiry
  before they're ever sent), **leaked tokens** (popped-but-unsent links), and refill complexity.
- **Secret exposure is a comparable trust boundary.** The secret already ships inside the app bundle
  today (`expo.extra.mintApiSecret`, injected by `app.config.js` from the EAS
  `MINT_API_SECRET` env var). Placing it in the App Group container — a sandbox shared only among
  this Apple-Team app + its own extensions — is the *same* trust boundary, not a new leak.
- **Reuses the exact contract** in §2.2 with **no Worker changes**.

The one real weakness of (a) is that **iMessage extensions have tight memory/time budgets and
compact-mode network can be flaky/offline**. Mitigate with a **hybrid**: the RN app keeps a small
(e.g. 3–5) **pre-minted fallback pool** in the App Group; the extension tries a live mint first
(short timeout), and on failure/offline **pops a pre-minted link** instead. Pure (a) is acceptable
for v1 if we accept "no network in Messages → show a retry/offline state."

> **DECISION 2 (mint architecture):** (a) direct mint from the extension. *(Recommended.)*
> **DECISION 2b:** ship pure (a) for v1, or (a)+fallback pool hybrid for offline resilience?
> *(Recommendation: hybrid if effort allows; otherwise pure (a) with a clear offline state.)*

### 5.3 End-to-end sequence (option a)

```
Messages "+" → open Dunbar extension (MSMessagesAppViewController)
  1. Read App Group config (name, secret, baseURL, ownerRef, fields, ttl, template).
     - If requesterName empty  → show "Open Dunbar to set your name" state (no mint).
  2. User taps "Request updated info" (optionally picks fields in expanded mode).
  3. token = random(24 base62); expiresAt = now + ttl.
  4. POST /api/friend-update/mint  { token, ownerRef, requesterName, fields, expiresAt }
        (knownName OMITTED — recipient unknown).
     - On failure (hybrid): pop a pre-minted token from the App Group pool instead.
  5. Compose MSMessage (URL = friend-update link) OR insert plain text (see §6).
     conversation.insert(message) → user taps Send in Messages.
  6. Append { token, fields, mintedAt, expiresAt, origin:"imessage" } to App Group
     "pendingMints" list.

Later, RN app foreground (_layout.tsx):
  7. drainPendingImessageMints(): read App Group "pendingMints", insert an
     info_requests row per token (personId = NULL / unattached), clear the list.
  8. pullInfoRequestAnswers() polls /answer for pending tokens (already runs).
  9. On received: applyInfoRequestAnswer must CREATE a person from answers.name
     (unattached branch) → land in "New and Updated" (enteredNewAt + infoUpdatedAt),
     fill fields, then purge.
```

---

## 6. App Group data contract (`group.com.dunbarapp.mobile`)

Use the **same App Group** as the Share extension. Recommended storage: a single JSON file in the
group container (atomic writes, easy list semantics) — or shared `UserDefaults(suiteName:)` for the
scalar config and a file for the list. Below is the file-based contract.

### 6.1 App → Extension (written by RN, read by Swift)
`dunbar-imessage-config.json`:
```jsonc
{
  "requesterName": "Ryan Holmes",     // getUserDisplayName(); "" ⇒ extension shows setup state
  "firstName": "Ryan",                // firstNameOf(displayName), for copy
  "ownerRef": "dev_xxx",              // getOrCreateAnonId()
  "friendUpdateBaseUrl": "https://thedunbar.app",
  "mintApiSecret": "…",              // "" ⇒ backend dormant; extension must no-op the mint
  "defaultFields": ["mailing_address", "birthday"],  // DEFAULT_FIELDS from request-info.tsx
  "ttlMs": 5184000000,                // INFO_REQUEST_TTL_MS (60 days)
  "messageTemplate": "Hi! This is {name}'s assistant Dunbar. {name} asked me to help them keep in better touch. If you have a moment, you can share your {fields} here:",
  "updatedAt": 1730000000000
}
```
- **Written when:** app launch/foreground and whenever the display name, profile, or secret changes
  (hook into the existing `useUserDisplayName` store + the `_layout.tsx` foreground sync).
- **`messageTemplate`** deliberately has **no `{firstname}` token** (recipient unknown). It uses
  `{name}` (the user) and `{fields}` placeholders the Swift side substitutes. Writing the template
  into the App Group keeps copy in one place (RN owns it) and avoids Swift/JS drift — **recommended
  over re-implementing `buildInfoRequestMessage` in Swift.**
- **Optional pre-minted pool** (hybrid only): `dunbar-imessage-pool.json` = an array of
  `{ token, fields, expiresAt }` the app keeps topped up and the extension pops from.

### 6.2 Extension → App (written by Swift, read by RN)
`dunbar-imessage-pending-mints.json` — an append-only list drained by the app:
```jsonc
[
  { "token": "AbC…24", "fields": ["mailing_address","birthday"],
    "mintedAt": 1730000000000, "expiresAt": 1735184000000,
    "minted": true,            // true = server mint succeeded; false = pool/offline fallback
    "origin": "imessage" }
]
```

### 6.3 RN import/drain path
- New module `src/lib/imessage-bridge.ts` (pure, unit-testable) + a thin native reader for the App
  Group file (a tiny Expo module or `expo-file-system` pointed at the shared container path).
- `writeImessageConfig()` — serialize §6.1 from the display-name/profile/config stores.
- `drainPendingImessageMints()` — read §6.2, and for each entry `createInfoRequest`-style insert an
  `info_requests` row with **`personId = null`** (unattached) + a new **`origin`** discriminator,
  then clear the file. Call it from the `_layout.tsx` foreground sync, right before
  `pullInfoRequestAnswers()`.
- If `minted:false` (fallback pool token that the extension used) the app should also **best-effort
  mint it now** so it's registered server-side before polling.

> **DECISION 3 (App Group storage shape):** JSON files in the group container (recommended) vs
> shared `UserDefaults`. *(Recommendation: JSON file(s) — cleaner list semantics for the pending
> list; optionally `UserDefaults` for the scalar config.)*

---

## 7. Recipient-identity handling (the "unattached link" flow)

**Approach: mint unattached → create/attach on answer, landing in "New and Updated."** Confirmed
viable against the existing backend + app, with these concrete changes:

1. **Backend:** none. `knownName` is already optional (§2.2).
2. **Schema (`src/data/schema.ts` + DDL in `src/data/db.ts`):**
   - Make `info_requests.personId` **nullable** (unattached rows), and add an
     **`origin TEXT NOT NULL DEFAULT 'in_app'`** column (`'in_app' | 'imessage'`). Follow the
     AGENTS.md rule: update both `schema.ts` and the `db.ts` DDL (additive migration only; never
     drop columns — mirrors the existing `enteredNewAt`/`infoUpdatedAt` pattern).
3. **`applyInfoRequestAnswer` (repository):** branch on `personId`:
   - **Attached (existing):** unchanged.
   - **Unattached (`personId == null`):** require a non-empty `answers.name`; **create** a person
     (reuse `createManualPerson` semantics) in the intake **`'new'`** circle with `enteredNewAt = now`,
     fill the answered fields non-destructively, stamp `infoUpdatedAt = now`, then back-fill
     `info_requests.personId`. If a strong match already exists (e.g. same phone/email in the
     answer), attach to it instead of creating a duplicate. Reuse the birthday-reschedule tail.
   - If `answers.name` is missing on an unattached answer (friend skipped their name): create a
     person with a neutral placeholder name (e.g. from the earliest answered field) so the update is
     never lost, or hold the row for manual triage — **DECISION 4b**.
4. **Poll:** `pullInfoRequestAnswers()` already iterates all `status:'pending'` rows, so unattached
   rows are polled with no change once they carry a nullable `personId`.

**Gaps explicitly called out:**
- `applyInfoRequestAnswer` currently *cannot create* a person — must be extended (above).
- `info_requests.personId NOT NULL` must relax — needs the additive migration above.
- Mint requires non-empty `requesterName` — if the user hasn't set a display name, the extension
  must show a "set your name in Dunbar" state and not mint.
- **Placeholder clutter is avoided** by deferring person creation to *answer time* (nothing appears
  in "New and Updated" until a friend actually responds).

**If an in-extension contact picker is desired later:** the extension would need the contact list
shared into it via the App Group (a serialized `{ id, name, phone?, email? }[]` snapshot the app
writes), letting the user pick a known contact and mint with `knownName` + attach `personId`
directly. This is heavier (privacy surface + keeping the snapshot fresh) and is **out of scope for
v1**; the unattached flow is the recommended v1.

> **DECISION 4 (recipient identity):** unattached link → create/update contact in "New and Updated"
> on answer. *(Recommended.)*
> **DECISION 4b:** behavior when an answer arrives with no name (placeholder-create vs hold for
> triage). *(Recommendation: create with a neutral placeholder so no update is silently lost.)*

---

## 8. Message insertion UX

- **Presentation:** default **compact** shows a single primary action ("Request updated info") plus
  a small fields summary; tapping it (optionally after **expanded** mode for field selection)
  mints + inserts. Use `requestPresentationStyle(.expanded)` only when the user wants to change
  fields.
- **Insert as `MSMessage` (rich bubble), not plain text.** Build an `MSMessageTemplateLayout`
  (`caption` = short ask e.g. *"Ryan's assistant would love your mailing address & birthday"*,
  `image`/icon = Dunbar mark) and set the message **`url`** to the friend-update link. Tapping the
  bubble opens the form. Use `conversation.insert(message)` (stages it; user still taps **Send**) —
  not `send()`.
  - *Alternative:* insert **plain text** = the full `buildInfoRequestMessage`-style note + link.
    Simpler, shows the whole sincere note, but loses the native rich-bubble affordance and the tap
    target. **Recommendation: rich `MSMessage` bubble** for native feel; keep the plain-text path as
    a fallback if `MSMessage` composition is problematic.
- **Copy source:** substitute the App Group `messageTemplate` (§6.1) in Swift (`{name}`, `{fields}`)
  so wording stays owned by RN. Do **not** re-implement `buildInfoRequestMessage` in Swift.
- **Session:** create a fresh `MSSession` per message; do not reuse across sends.

> **DECISION 5 (insertion format):** rich `MSMessage` bubble w/ URL (recommended) vs plain text.

---

## 9. Native target + provisioning plan

- **Bundle id:** `com.dunbarapp.mobile.imessage` (child of `com.dunbarapp.mobile`).
- **Target/product name:** a **DISTINCT** name — e.g. `DunbarMessages` (Xcode target) /
  display name **"Dunbar"** in the drawer. **Do NOT name the Xcode target `Dunbar`** (that caused
  the Share-extension provisioning collision — commit `26ee0c1`). Display name and target name are
  separate: the drawer label can read "Dunbar" while the target is `DunbarMessages`.
- **Entitlement:** App Group `group.com.dunbarapp.mobile` on the new extension **and** confirm it
  stays on the main app + Share extension.
- **RN-in-extension confirmation:** Messages targets are **native-only** in practice. Apple's model
  is a Swift `MSMessagesAppViewController`; the RN bridge-into-messages path (manually wiring
  `RCTRootView`) is unsupported by Expo's mainstream tooling, fragile across SDK bumps, and heavy
  for an extension's memory budget. `@bacons/apple-targets` treats `imessage` as
  `hasNoTemplate` (bring your own Swift). ⇒ **Write the UI in Swift/SwiftUI.**
- **Apple portal steps (learned from the Share extension):**
  1. Create App ID `com.dunbarapp.mobile.imessage`.
  2. **Assign the App Group** `group.com.dunbarapp.mobile` to that App ID (this was the step that
     bit us — App-Group assignment is required in the portal, not just in entitlements).
  3. Regenerate provisioning profiles — via **EAS with interactive credential regen**
     (`eas credentials` / `eas build` credential prompts), since a new target + entitlement forces
     new profiles.
  4. Team id `9X293F5QVH`, ASC app id `6785679511` (from `eas.json`) are unchanged.
- **CNG:** all of the above is expressed as config-plugin output; commit the `/targets` Swift source
  + `expo-target.config.js`, never hand-edited `ios/` files.

---

## 10. Config / tooling changes

- **`app.json`:**
  - Add the `@bacons/apple-targets` plugin (`"plugins": [ …, "@bacons/apple-targets" ]`).
  - Bump `expo.version` **`1.1.0` → `1.2.0`**.
  - Keep `iosAppGroupIdentifier`/App Group consistent; ensure the main-app entitlements include the
    App Group (the Share extension already relies on it).
- **`/targets/imessage/expo-target.config.js`** (new): `type: "imessage"`, distinct `name`
  (`DunbarMessages`), `displayName: "Dunbar"`, `bundleIdentifier: ".imessage"`,
  `frameworks: ["Messages","SwiftUI"]`, `entitlements: { "com.apple.security.application-groups": ["group.com.dunbarapp.mobile"] }`, `deploymentTarget: "16.4"` (match `expo-build-properties`).
- **`/targets/imessage/*.swift`** (new): `MessagesViewController.swift`
  (`MSMessagesAppViewController` subclass) + SwiftUI views + App Group reader/writer.
- **`app.config.js`:** already injects `mintApiSecret` into `expo.extra`. Ensure the value the RN app
  writes into the App Group config comes from the same resolved secret (so the extension and app
  agree). No secret should be hard-coded in Swift — it's read from the App Group at runtime.
- **`eas.json`:** no structural change required. `appVersionSource: "remote"` +
  production `autoIncrement: true` means **`buildNumber` auto-increments remotely** — do not
  hand-set it; only the `version` (`1.2.0`) bump in `app.json` is needed. A fresh
  `eas build --platform ios --profile production` will provision the new target.

---

## 11. Testing plan

**JS/TS unit tests (co-located `*.test.ts`, per repo testing conventions):**
- `src/lib/imessage-bridge.test.ts` — pure serialization of the App Group config (§6.1), and the
  drain/parse of pending mints (§6.2): malformed JSON tolerated, dedupe by token, expired-token
  filtering, `minted:false` re-mint decision.
- `src/lib/info-request*.test.ts` — extend for the unattached template (no `{firstname}`), and for
  `applyInfoRequestAnswer`'s **create-on-answer** branch (name present → creates person in `'new'`
  with `enteredNewAt`+`infoUpdatedAt`; name absent → placeholder/triage per DECISION 4b; strong
  match → attaches instead of duplicating).
- `src/lib/new-and-updated.test.ts` — confirm a freshly-created unattached contact surfaces in "New
  and Updated" for the 7-day window.
- Schema/migration: a repository test that an unattached `info_requests` row (null `personId`,
  `origin:'imessage'`) inserts, polls, and applies end-to-end (mock the Worker via existing MSW
  handlers in `src/mocks/handlers.ts`, v2 `http`/`HttpResponse`).

**Manual, on-device only (cannot be unit-tested):**
- The Swift extension in Messages: appears in the "+" drawer, compact/expanded UI, mint network call
  success + **offline behavior**, `MSMessage` bubble render + tap-through, insert-then-send.
- App Group round-trip on a real device (extension writes → app drains on next foreground).
- Provisioning: install a TestFlight `1.2.0` build and confirm the extension is signed/entitled.

---

## 12. Risks & open questions

- **iMessage App Store review:** interactive iMessage apps get extra scrutiny. Risks: the extension
  must be usable/meaningful standalone (not just a thin link generator), privacy text must cover the
  App Group data + the network mint, and inserting a URL bubble that opens a web form is fine but
  should be clearly the user's action. **Open:** confirm review guidelines for
  "utility that mints a link."
- **Extension resource limits:** `MSMessagesAppViewController` has tight memory/time budgets;
  compact mode especially. A synchronous network mint may be killed/slow → **this is the core
  argument for the hybrid fallback pool (DECISION 2b).**
- **Offline / flaky network in Messages:** with pure (a), an offline user can't mint. Decide the UX:
  disabled state + retry, or hybrid pool fallback.
- **Secret in App Group:** equivalent trust boundary to the existing in-bundle secret, but it does
  widen the surface to a second process. Acceptable given the current model; revisit if the secret
  is ever rotated to a per-request/asymmetric scheme.
- **Recipient-identity product decision:** unattached links mean the *user* never labels who they
  asked; the contact only appears after the friend answers (with the name *they* type). Confirm this
  is the desired product behavior vs. an in-extension contact picker (heavier; §7).
- **`requesterName` empty:** extension must gracefully require the user to set their name in the app
  first (mint rejects empty `requesterName`).
- **Config-plugin coexistence:** `@bacons/apple-targets` + `expo-share-intent` both patch the Xcode
  project at prebuild — verify no target-name/entitlement collisions and that both extensions build.
- **Answer attribution / dedupe:** two unattached requests answered by the same person could create
  two contacts — the create-on-answer path should match on phone/email when present (§7).
- **Backend still dormant in prod?** `MINT_API_SECRET` ships empty by default and is activated via
  the EAS env var; confirm it's live before relying on the round-trip, else the extension composes a
  link that is never server-registered (link would 404 on the form).

---

## 13. Decisions the user must make (summary)

1. **Tooling** — `@bacons/apple-targets` + native Swift. *(Recommended.)*
2. **Mint architecture** — (a) extension mints directly. *(Recommended.)*
   - **2b.** Pure (a) vs (a)+pre-minted fallback pool for offline resilience. *(Rec: hybrid if effort
     allows.)*
3. **App Group storage shape** — JSON file(s) in the group container. *(Recommended.)*
4. **Recipient identity** — unattached link → create/update contact in "New and Updated" on answer.
   *(Recommended; in-extension contact picker deferred.)*
   - **4b.** No-name answer handling: placeholder-create vs hold-for-triage. *(Rec: placeholder-create.)*
5. **Insertion format** — rich `MSMessage` bubble w/ URL vs plain text. *(Rec: rich bubble.)*
6. **Target/display name** — Xcode target `DunbarMessages`, drawer display "Dunbar". *(Rec.)*
7. **Ship gate** — confirm the Cloudflare `MINT_API_SECRET` backend is live for `1.2.0` (else the
   extension mints links that won't resolve).
