# iMessage App Extension — Technical Spec (Friend-Update Link)

**Status:** Rev 3 — v1 SHIPPED as a Conversation-Starter-only extension (identity-free), in native
`1.2.0`. Friend-update design below is retained as a documented FUTURE enhancement. · **Not OTA-able**
(new native target). · *(The unified product line has since advanced to `1.3.1` — see
[`architecture.md`](architecture.md); the version notes in this spec describe the state at the time
the extension was designed.)*

> **Rev 3 — what actually shipped in `1.2.0` (SUPERSEDES the mint architecture below for v1):**
> The `1.2.0` iMessage extension is an **identity-free Conversation Starter picker**, NOT the
> friend-update mint flow. It appears in the Messages "+" drawer as **"Dunbar"** and its ONLY feature
> is to insert a **conversation starter** (from `src/lib/conversation-starters.ts`) into the compose
> field via `activeConversation.insertText(_:)` as plain, editable text (the user edits, then taps
> Send — never auto-sent). It does **not** know the recipient, does **not** mint links, does **not**
> call the friend-update / info-request / mint backend, and needs **no contact snapshot and no App
> Group data at runtime**.
>
> - **Starter data path (chosen):** build-time generated JSON resource. A pure builder
>   (`src/lib/imessage-starters.ts`) mirrors the starter library; `scripts/generate-imessage-starters.mjs`
>   bundles it with esbuild and writes `targets/imessage/ConversationStarters.json`, which Xcode's
>   file-system-synchronized target group bundles into the extension. The starter text/categories
>   therefore trace to `conversation-starters.ts` with no hand-retyped copy (a co-located unit test
>   enforces sync). No App Group is needed for starters.
> - **Invite section (extension-only):** the extension additionally surfaces an **"Invite"** category
>   (key `invite`) appended in `buildImessageStartersResource()` and sourced from the shared invite copy
>   in `src/lib/invite.ts` (`inviteMessage(buildInviteUrl('imessage'))`). Picking it inserts the full
>   first-person invite note + Dunbar invite link (carrying a `ref=imessage` attribution tag) into the
>   compose field like any other starter. This category is **deliberately NOT** added to the in-app
>   picker's `CONVERSATION_STARTER_CATEGORIES` — it exists only in the bundled extension resource.
> - **`{firstname}` handling:** identity-free ⇒ the token resolves to the shared no-name fallback
>   `"there"` (`FALLBACK_FIRST_NAME`), exactly like `personalizeStarter(template, "")`. The Swift side
>   does the same literal, case-insensitive swap, so inserted text never contains a literal
>   `{firstname}`.
> - **Native pieces:** `@bacons/apple-targets` config plugin; `/targets/imessage/expo-target.config.js`
>   (`type: "imessage"`, target `DunbarMessages`, display "Dunbar", bundle `com.dunbarapp.mobile.imessage`,
>   App Group `group.com.dunbarapp.mobile`, `deploymentTarget "16.4"`); a committed `Info.plist`
>   (principal class `MessagesViewController`, no sticker default); and Swift
>   (`MessagesViewController` + SwiftUI `ConversationStartersView` + `StarterLibrary`).
> - **The App Group entitlement is still declared** (matching the app + Share extension, and leaving
>   the door open for the friend-update flow) but v1 reads nothing from it.
> - **Everything below (§2, §5–§8, mint/contact-snapshot/unattached-link architecture) is the FUTURE
>   friend-update enhancement, retained for reference and NOT built in v1.** Read §3, §4, and §9 for the
>   tooling / provisioning / App-Group lessons that DID apply.
>
> - **Rev 2:** contact-picker (attached, pre-filled) is now the v1 flow per product feedback;
>   unattached link demoted to fallback. The idea of storing the iMessage participant UUID at import
>   and mapping it via Cloudflare was evaluated and is **impossible** (Apple's participant UUID is
>   opaque, per-app/per-device, never exposed at import, and not reversible to a contact — see §7).
> - **Rev 1:** original spec — unattached link as v1, create-on-answer into "New and Updated."

---

## 1. Executive summary

Add Dunbar to the iOS Messages **"+" app drawer** as an **interactive iMessage app**. Inside a
Messages conversation the user taps Dunbar, **picks the friend they're messaging from a searchable
contact list**, and Dunbar **mints a "request updated info" friend-update link and inserts it into
the conversation as a message bubble** the user then sends. This is a new *entry point* on top of the
friend-update / info-request system already shipping in the app (`src/lib/info-request*.ts`, the
`info_requests` table, and the Cloudflare Worker at `dunbar-website`). No new server contract is
required — the extension reuses the existing `POST /api/friend-update/mint` endpoint and the existing
foreground poll picks up answers.

**v1 = contact-picker, attached + pre-filled.** Because an iMessage extension
(`MSMessagesAppViewController`) runs in a **separate process** from the RN app and iOS only exposes
**opaque per-app participant UUIDs** (`MSConversation.localParticipantIdentifier` /
`remoteParticipantIdentifiers`) — never the recipient's name or phone — the extension **cannot**
auto-detect who the conversation is with. We resolve this with an **in-extension contact picker**:
the *sender* taps who they're messaging (a searchable list backed by a lean contact snapshot in the
App Group, §6). The minted link is then:

- **Attached** to that contact's `personId` up front, so when the friend answers, the answer
  auto-lands on the correct **existing** contact — **the friend never types their own name and never
  re-identifies themselves.**
- **Scoped to the missing fields only** — pre-filled with what we already know, so the friend only
  fills genuine gaps. (The friend-update form already renders just the requested `fields_json`.)

**Unattached link = fallback only.** When the recipient is *not* in the user's contacts (or the
snapshot is unavailable), we fall back to minting an **unattached** link; the friend supplies their
own name and the answer lands a new/updated contact into the **"New and Updated"** intake circle —
reusing the existing `applyInfoRequestAnswer` → `infoUpdatedAt`/`enteredNewAt` machinery (with one
deliberate extension for this path only: answer application must be able to *create* a person, not
just update one). The attached v1 path never creates — it uses `applyInfoRequestAnswer`'s existing
update path against the known `personId`.

The recipient-identity constraint is therefore **resolved by an in-extension picker**: we move the
one identifying tap **from the friend to the sender** (one tap in the extension); we cannot eliminate
it, because iOS never hands the extension a mappable identity.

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

> **✅ Attached v1 path reuses this as-is:** when the sender picks a contact (§7), the link is minted
> against the existing `personId`, so the answer flows through `applyInfoRequestAnswer`'s **existing
> update path** — no create needed, no schema change strictly required for the happy path.
>
> **⚠️ Gap for the unattached *fallback* only:** `applyInfoRequestAnswer` **never creates a person**
> and `info_requests.personId` is **NOT NULL**. The fallback (recipient not in contacts) needs a
> create-on-answer path and a nullable `personId` (§5, §7). This is the main implementation change,
> but it is now scoped to the fallback branch rather than v1.

### 2.4 Identity + copy inputs the extension needs
- User display name: `getUserDisplayName()` / `useUserDisplayName()` (`user_display_name` setting).
  First name via `firstNameOf()` (`src/lib/broadcast.ts`).
- `ownerRef`: `getOrCreateAnonId()` (`src/lib/analytics.ts`, `anon_id` setting) — used for mint
  rate-limiting and grouping.
- Message copy: `buildInfoRequestMessage({ userName, fields, link })`
  (`src/lib/info-request.ts`) — note it **bakes in a `{firstname}` token** that the in-app send loop
  personalizes per recipient. In the **attached v1 flow the extension knows the picked contact's
  first name** (from the snapshot, §6), so it *can* substitute `{firstname}` and personalize the
  copy. In the **unattached fallback** there is no recipient name, so it must fall back to a *variant*
  template with no `{firstname}` (see §6).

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

> **⚠️ Pool-vs-attached tension (new in Rev 2):** the attached v1 link is **per-contact and
> per-fields** (`personId` + `missingFields` differ every time), so a pre-minted pool **cannot** be
> attached ahead of time — a pooled link would have to be **generic/unattached**. Consequences: an
> offline send that falls back to a pooled token is effectively the **unattached fallback flow**
> (create-on-answer), even if the sender did pick a contact. Options: (i) keep the pool but treat any
> pooled send as unattached and reconcile on drain (the app knows which contact was picked, so it can
> **re-associate the pending mint to `personId` at drain time** if it recorded the pick); or (ii)
> drop the pool for v1 and accept a clean offline state for attached sends. This tension did not exist
> when v1 was unattached.

> **DECISION 2 (mint architecture):** (a) direct mint from the extension. *(Recommended.)*
> **DECISION 2b:** ship pure (a) for v1, or (a)+fallback pool hybrid for offline resilience?
> *(Recommendation: pure (a) with a clear offline state for v1 — the per-contact/per-fields attached
> link makes a pre-minted pool generic/unattached, which undercuts the whole point of the picker.
> Revisit the hybrid once the attached flow is stable.)*

### 5.3 End-to-end sequence (option a)

**Attached v1 flow (contact picker) — the primary path:**

```
Messages "+" → open Dunbar extension (MSMessagesAppViewController)
  1. Read App Group config (name, secret, baseURL, ownerRef, ttl, template) AND the
     contacts snapshot dunbar-imessage-contacts.json (§6).
     - If requesterName empty     → show "Open Dunbar to set your name" state (no mint).
     - If snapshot missing/empty  → degrade to the unattached fallback flow (below).
  2. Sender searches/taps the contact they're messaging (searchable list, client-side
     filter over the snapshot). Selection = { personId, displayName, firstName,
     missingFields }.
  3. fields = the picked contact's missingFields (the genuine gaps we still need).
     If missingFields is empty → nothing to ask; show "you already have everything."
  4. token = random(24 base62); expiresAt = now + ttl.
  5. POST /api/friend-update/mint
        { token, ownerRef, requesterName, firstName?, knownName?, fields, expiresAt }
        (knownName = the contact's display name; the form pre-fills / scopes to `fields`).
  6. Compose MSMessage (URL = friend-update link), caption personalized with the
     contact's first name (§8). conversation.insert(message) → user taps Send.
  7. Append { token, personId, fields, mintedAt, expiresAt, minted:true,
     origin:"imessage" } to App Group "pendingMints" list (personId PRESENT = attached).

Later, RN app foreground (_layout.tsx):
  8. drainPendingImessageMints(): read "pendingMints"; for each entry WITH personId,
     insert an info_requests row ATTACHED to that personId (origin:'imessage'),
     clear the list.
  9. pullInfoRequestAnswers() polls /answer for pending tokens (already runs).
 10. On received: applyInfoRequestAnswer follows its EXISTING update path against the
     known personId — fills the gap fields non-destructively, stamps infoUpdatedAt
     (already-sorted person keeps their circle), then purge. NO person is created; the
     friend never re-identified themselves.
```

**Unattached fallback flow — recipient not in contacts (or snapshot unavailable):**

```
  2'. Sender chooses "Not in my contacts / new person" (or snapshot was empty).
  3'. fields = default fields (or user-selected in expanded mode).
  5'. POST /api/friend-update/mint { token, ownerRef, requesterName, fields, expiresAt }
        (knownName OMITTED — recipient unknown).
  7'. Append { token, fields, mintedAt, expiresAt, minted:true, origin:"imessage" }
      WITHOUT personId (absent = unattached).
  8'. drainPendingImessageMints(): entries WITHOUT personId insert an info_requests row
      with personId = NULL (unattached).
 10'. On received: applyInfoRequestAnswer must CREATE a person from answers.name
      → land in "New and Updated" (enteredNewAt + infoUpdatedAt), fill fields, then
      purge. (Requires the nullable-personId + create-on-answer changes in §7.)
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
- **`messageTemplate`** now carries an **optional `{firstname}` token** used in the attached flow
  (the extension knows the picked contact's first name). It also uses `{name}` (the user) and
  `{fields}` placeholders the Swift side substitutes. For the unattached fallback the Swift side
  strips/skips `{firstname}`. Writing the template into the App Group keeps copy in one place (RN
  owns it) and avoids Swift/JS drift — **recommended over re-implementing `buildInfoRequestMessage`
  in Swift.**
- **Optional pre-minted pool** (hybrid only): `dunbar-imessage-pool.json` = an array of
  `{ token, fields, expiresAt }` the app keeps topped up and the extension pops from. **Note:** pool
  tokens are necessarily **generic/unattached** (they predate contact selection), so a pooled send
  reconciles as the unattached fallback unless the app re-associates it at drain time — see the
  pool-vs-attached tension in §5.2.

### 6.1a App → Extension contacts snapshot (the key new piece for the picker)
`dunbar-imessage-contacts.json` — a **lean, searchable** snapshot the extension's picker reads:
```jsonc
[
  {
    "personId": "p_abc123",
    "displayName": "Jordan Lee",
    "phone": "+15551234567",          // optional — for disambiguation/search only
    "email": "jordan@example.com",    // optional — for disambiguation/search only
    "missingFields": ["mailing_address", "birthday"]  // ONLY the gaps we don't already have
  }
]
```
- **Shape:** an array of `{ personId, displayName, phone?, email?, missingFields: string[] }`.
  `missingFields` is computed from the **same field set** `['mailing_address','birthday','email','phone']`
  and lists **only fields we don't already have** for that person — this is exactly what the minted
  link is scoped to, so the friend only fills genuine gaps.
- **When written / refreshed:** on **app launch/foreground**, on **contact add/edit/import**, and
  when the **profile / known-fields change** (a person gaining/losing a field changes their
  `missingFields`). Hook into the existing `_layout.tsx` foreground sync so the snapshot is refreshed
  alongside `writeImessageConfig()`. **Staleness is bounded to "since last app foreground"** — the
  extension always reads the most recent snapshot the app wrote.
- **Privacy note:** this is a **duplicate** of contact data living in the shared sandbox. It sits
  behind the **same trust boundary** as the app's own SQLite DB (sandboxed to this Apple-Team app +
  its extensions), but it *is a copy*, so keep it **minimal** — `displayName`, optional phone/email
  for search, and `missingFields`; **no notes, no history, no relationship data.** It must be
  **clearable** (wipe the file on logout / "clear data" / when the App Group is reset), and it should
  be re-derivable purely from the local DB.
- **Size / performance:** the extension has **tight memory/time budgets**, so keep rows lean (the
  five fields above, short strings). Search is **client-side** over the in-memory array. For large
  lists (hundreds+), approaches in priority order: (1) lean rows as specified; (2) client-side
  substring filter with light debouncing; (3) if a snapshot ever grows large enough to strain the
  extension, **cap** it (e.g. most-recently-contacted N) and/or move to an **incremental / indexed**
  format (chunked file or a `UserDefaults`-backed index) — deferred until measured as a problem.

> **DECISION 3b (contacts-snapshot scope & refresh):** lean `{ personId, displayName, phone?, email?,
> missingFields }` rows, refreshed on app foreground + contact/profile change, clearable, client-side
> search. *(Recommended — see recommendation rationale in §13.)*

### 6.2 Extension → App (written by Swift, read by RN)
`dunbar-imessage-pending-mints.json` — an append-only list drained by the app:
```jsonc
[
  // Attached (v1): personId PRESENT → answer attaches to the existing contact.
  { "token": "AbC…24", "personId": "p_abc123",
    "fields": ["mailing_address","birthday"],
    "mintedAt": 1730000000000, "expiresAt": 1735184000000,
    "minted": true,            // true = server mint succeeded; false = pool/offline fallback
    "origin": "imessage" },
  // Unattached fallback: personId ABSENT → create-on-answer into "New and Updated".
  { "token": "XyZ…24",
    "fields": ["mailing_address","birthday"],
    "mintedAt": 1730000000000, "expiresAt": 1735184000000,
    "minted": true, "origin": "imessage" }
]
```
- **`personId`** is **present** for the attached v1 flow (the sender picked a contact) and
  **absent** for the unattached fallback. The drain path branches on its presence (§6.3).
- **`fields`** is the per-send scope: the picked contact's `missingFields` for attached, or the
  default/selected fields for the fallback.

### 6.3 RN import/drain path
- New module `src/lib/imessage-bridge.ts` (pure, unit-testable) + a thin native reader/writer for the
  App Group files (a tiny Expo module or `expo-file-system` pointed at the shared container path).
- `writeImessageConfig()` — serialize §6.1 from the display-name/profile/config stores.
- `writeImessageContacts()` — serialize §6.1a: read the local people, compute each person's
  `missingFields` over `['mailing_address','birthday','email','phone']`, emit the lean rows, and
  atomically write `dunbar-imessage-contacts.json`. Call it alongside `writeImessageConfig()` on
  foreground and after any contact add/edit/import or profile/known-field change. Provide a
  `clearImessageContacts()` for logout / clear-data.
- `drainPendingImessageMints()` — read §6.2, and for each entry insert an `info_requests` row with a
  new **`origin`** discriminator, then clear the file. Branch on `personId`:
  - **Attached (`personId` present):** insert the row **attached to that `personId`** (existing
    NOT-NULL path works unchanged). This is the v1 case.
  - **Unattached (`personId` absent):** insert with **`personId = null`** (needs the nullable-column
    migration in §7).
  Call it from the `_layout.tsx` foreground sync, right before `pullInfoRequestAnswers()`.
- If `minted:false` (fallback pool token that the extension used) the app should also **best-effort
  mint it now** so it's registered server-side before polling. Because pool tokens are generic, the
  app can **re-associate the pending mint to the picked `personId` at drain time** if the extension
  recorded which contact was selected (see §5.2 pool-vs-attached tension).

> **DECISION 3 (App Group storage shape):** JSON files in the group container (recommended) vs
> shared `UserDefaults`. *(Recommendation: JSON file(s) — cleaner list semantics for the pending
> list; optionally `UserDefaults` for the scalar config.)*

---

## 7. Recipient-identity handling (contact-picker attached — primary; unattached — fallback)

### 7.0 The caveat, stated plainly
iOS gives the extension **only opaque, unmappable participant UUIDs**
(`MSConversation.localParticipantIdentifier` / `remoteParticipantIdentifiers`). Therefore **recipient
detection is NOT automatic** — the extension cannot know who the conversation is with. We resolve
this by having the **sender tap the contact** (one tap in the extension, from a searchable list). We
move that one identifying tap **from the friend to the sender**; **we cannot eliminate it.**

> **Evaluated and impossible — "store UUID on import → map via Cloudflare":** the idea of persisting
> the iMessage participant UUID at contact-import time and later reversing it to a `personId` (via
> Cloudflare or anything else) **does not work.** Apple's participant identifier is **opaque**,
> **per-app *and* per-device** (a different value in a different app or on a different device for the
> same human), **never exposed at import** (it only exists inside a live `MSConversation` in the
> extension), and **not reversible** to a phone number, email, or contact. There is no point at which
> we could capture a UUID that would later match what the extension sees. This is why the **sender's
> one tap** (the picker) is the design, not automatic detection.

### 7.1 Primary: contact-picker, attached + pre-filled (v1)
The sender picks the recipient from the App Group contacts snapshot (§6.1a). The link is minted
**attached to that `personId`** and **scoped to the contact's `missingFields`**. When the friend
answers, the answer auto-lands on the **existing** contact — **the friend never types their own name
and never re-identifies themselves**, and they only fill the genuine gaps.

- **Backend:** none. The attached mint passes `knownName` (the contact's display name) and the
  gap `fields`; both are already supported (§2.2). The friend-update form already renders only the
  requested `fields_json`, so scoping is free.
- **Schema:** the attached happy path needs **no schema change** — it attaches to an existing
  NOT-NULL `personId`. (The nullable column below is only for the fallback.)
- **`applyInfoRequestAnswer`:** uses its **existing update path** against the known `personId` — fills
  the gap fields non-destructively, optionally applies `infoAnswerPlacementPatch` (an already-sorted
  person keeps their circle and just gets a fresh `infoUpdatedAt`), reuses the birthday-reschedule
  tail. **No person is created.**
- **Poll:** unchanged — `pullInfoRequestAnswers()` already handles attached rows.

### 7.2 Fallback: unattached link → create-on-answer (recipient not in contacts)
Used only when the recipient is **not in the user's contacts** (or the snapshot is unavailable). Mint
**unattached**; when the friend answers they supply their own name, and the answer lands a new/updated
contact in **"New and Updated."** This path still needs the create-on-answer machinery:

1. **Backend:** none. `knownName` is already optional (§2.2).
2. **Schema (`src/data/schema.ts` + DDL in `src/data/db.ts`):**
   - Make `info_requests.personId` **nullable** (unattached rows), and add an
     **`origin TEXT NOT NULL DEFAULT 'in_app'`** column (`'in_app' | 'imessage'`). Follow the
     AGENTS.md rule: update both `schema.ts` and the `db.ts` DDL (additive migration only; never
     drop columns — mirrors the existing `enteredNewAt`/`infoUpdatedAt` pattern). These are still
     needed for the fallback even though v1 attached doesn't use them.
3. **`applyInfoRequestAnswer` (repository):** branch on `personId`:
   - **Attached (`personId != null`):** existing update path (§7.1) — unchanged.
   - **Unattached (`personId == null`):** require a non-empty `answers.name`; **create** a person
     (reuse `createManualPerson` semantics) in the intake **`'new'`** circle with `enteredNewAt = now`,
     fill the answered fields non-destructively, stamp `infoUpdatedAt = now`, then back-fill
     `info_requests.personId`. If a strong match already exists (e.g. same phone/email in the
     answer), attach to it instead of creating a duplicate. Reuse the birthday-reschedule tail.
   - If `answers.name` is missing on an unattached answer (friend skipped their name): create a
     person with a neutral placeholder name (e.g. from the earliest answered field) so the update is
     never lost, or hold the row for manual triage — **DECISION 4b** (applies to the *fallback only*).
4. **Poll:** `pullInfoRequestAnswers()` already iterates all `status:'pending'` rows, so unattached
   rows are polled with no change once they carry a nullable `personId`.

**Gaps explicitly called out (fallback path):**
- `applyInfoRequestAnswer` currently *cannot create* a person — must be extended (above).
- `info_requests.personId NOT NULL` must relax — needs the additive migration above.
- Mint requires non-empty `requesterName` — if the user hasn't set a display name, the extension
  must show a "set your name in Dunbar" state and not mint (applies to both paths).
- **Placeholder clutter is avoided** by deferring person creation to *answer time* (nothing appears
  in "New and Updated" until a friend actually responds).

### 7.3 Optional enhancement — learn thread→contact over time (NOT v1)
After the **first attached send in a conversation**, cache that thread's opaque
`remoteParticipantIdentifier → personId` mapping **locally** (in the app, not the snapshot). On a
**repeat** request in the **same thread**, the extension can pre-select the contact, saving the tap.
**Caveats:** this only works *after* the first manual pick in that thread (the UUID is only observable
once the extension has run there), it is **per-app/per-device** so it never transfers, and it **cannot
bootstrap the first request** in any thread. Documented as a future nicety, explicitly out of v1
scope.

> **DECISION 4 (recipient identity):** **contact-picker attached (v1)** — sender picks the contact,
> link is attached to `personId` and scoped to `missingFields`; **unattached link is the fallback**
> for recipients not in contacts. *(Recommended.)*
> **DECISION 4b:** behavior when an answer arrives with no name — placeholder-create vs hold for
> triage. **Now applies to the unattached fallback only** (the attached path never needs the friend's
> name). *(Recommendation: create with a neutral placeholder so no update is silently lost.)*

---

## 8. Message insertion UX

- **Presentation:** the **attached v1 flow** typically needs **expanded** mode to show the
  **searchable contact picker** (the sender taps who they're messaging). After a pick, compact mode
  can show the confirmed contact + gap-fields summary and the primary action ("Request updated info").
  The **unattached fallback** ("Not in my contacts") shows the field summary directly. Use
  `requestPresentationStyle(.expanded)` to present the picker / field selection.
- **Insert as `MSMessage` (rich bubble), not plain text.** Build an `MSMessageTemplateLayout`
  (`caption` = short ask, `image`/icon = Dunbar mark) and set the message **`url`** to the
  friend-update link. Tapping the bubble opens the form. Use `conversation.insert(message)` (stages
  it; user still taps **Send**) — not `send()`.
  - **Personalized caption (attached flow):** because we know the picked contact, the caption can use
    their **first name** — e.g. *"Hi Jordan — Ryan's assistant would love your mailing address &
    birthday."* In the unattached fallback, drop the name — e.g. *"Ryan's assistant would love your
    mailing address & birthday."*
  - *Alternative:* insert **plain text** = the full `buildInfoRequestMessage`-style note + link.
    Simpler, shows the whole sincere note, but loses the native rich-bubble affordance and the tap
    target. **Recommendation: rich `MSMessage` bubble** for native feel; keep the plain-text path as
    a fallback if `MSMessage` composition is problematic.
- **Copy source:** substitute the App Group `messageTemplate` (§6.1) in Swift (`{name}`, `{fields}`)
  so wording stays owned by RN. Do **not** re-implement `buildInfoRequestMessage` in Swift.
- **Session:** create a fresh `MSSession` per message; do not reuse across sends.

> **DECISION 5 (insertion format):** rich `MSMessage` bubble w/ URL (recommended) vs plain text —
> caption personalized with the picked contact's first name in the attached flow.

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
- `src/lib/imessage-bridge.test.ts` — pure serialization of the App Group config (§6.1) **and the
  contacts snapshot (§6.1a)**: `writeImessageContacts()` emits lean `{ personId, displayName, phone?,
  email?, missingFields }` rows; `missingFields` is computed correctly over
  `['mailing_address','birthday','email','phone']` (present fields excluded); a fully-known person has
  empty `missingFields`; `clearImessageContacts()` wipes the file; no notes/history leak into the
  snapshot. Plus the drain/parse of pending mints (§6.2): malformed JSON tolerated, dedupe by token,
  expired-token filtering, `minted:false` re-mint decision, **and `personId` presence routing**
  (present → attached insert; absent → unattached insert).
- `src/lib/info-request*.test.ts` — cover **both** branches of `applyInfoRequestAnswer`:
  - **Attached (v1):** answer against a known `personId` fills gap fields non-destructively, stamps
    `infoUpdatedAt`, keeps an already-sorted person's circle, and **creates no new person** even when
    `answers.name` is present. Attached template substitutes `{firstname}`.
  - **Unattached fallback:** name present → creates person in `'new'` with
    `enteredNewAt`+`infoUpdatedAt`; name absent → placeholder/triage per DECISION 4b; strong match →
    attaches instead of duplicating; template omits `{firstname}`.
- `src/lib/new-and-updated.test.ts` — confirm a freshly-created **unattached-fallback** contact
  surfaces in "New and Updated" for the 7-day window, and that an **attached** answer to an
  already-sorted contact does **not** move them into intake.
- Schema/migration: repository tests that (a) an **attached** `info_requests` row
  (`origin:'imessage'`, non-null `personId`) inserts, polls, and applies via the update path; and (b)
  an **unattached** row (null `personId`, `origin:'imessage'`) inserts, polls, and creates-on-answer
  end-to-end (mock the Worker via existing MSW handlers in `src/mocks/handlers.ts`, v2
  `http`/`HttpResponse`).

**Manual, on-device only (cannot be unit-tested):**
- The Swift extension in Messages: appears in the "+" drawer, compact/expanded UI, **contact picker
  loads from the snapshot + client-side search works**, mint network call success + **offline
  behavior**, personalized `MSMessage` caption render + tap-through, insert-then-send.
- **Attached round-trip:** pick a known contact → send → friend answers only the gap fields → answer
  lands on the **existing** contact (no duplicate, no re-identification).
- **Fallback round-trip:** "Not in my contacts" → send → friend answers with name → new contact in
  "New and Updated."
- **Snapshot freshness:** add/edit a contact in the app, foreground, confirm the extension's picker
  reflects the change; confirm `missingFields` shrinks after a contact is completed.
- App Group round-trip on a real device (extension writes pending mints → app drains on next
  foreground; app writes config + contacts snapshot → extension reads them).
- Provisioning: install a TestFlight `1.2.0` build and confirm the extension is signed/entitled.

---

## 12. Risks & open questions

- **iMessage App Store review:** interactive iMessage apps get extra scrutiny. Risks: the extension
  must be usable/meaningful standalone (not just a thin link generator), privacy text must cover the
  App Group data + the network mint, and inserting a URL bubble that opens a web form is fine but
  should be clearly the user's action. **Open:** confirm review guidelines for
  "utility that mints a link."
- **Extension resource limits:** `MSMessagesAppViewController` has tight memory/time budgets;
  compact mode especially. A synchronous network mint may be killed/slow → argues for a resilient
  offline state (DECISION 2b). Note the pre-minted pool is now a weaker mitigation because pooled
  links can't be attached (see the pool-vs-attached tension below), so a clean offline state is the
  preferred v1 answer.
- **Offline / flaky network in Messages:** with pure (a), an offline user can't mint. Decide the UX:
  disabled state + retry, or hybrid pool fallback.
- **Secret in App Group:** equivalent trust boundary to the existing in-bundle secret, but it does
  widen the surface to a second process. Acceptable given the current model; revisit if the secret
  is ever rotated to a per-request/asymmetric scheme.
- **Contact-snapshot freshness & privacy (new in Rev 2):** the picker reads a **duplicated** contact
  snapshot in the App Group. **Freshness** is bounded to "since last app foreground," so a contact
  added/edited without a subsequent app foreground won't appear in the picker (mitigation: refresh on
  foreground + on contact/profile change; the fallback path still works for anyone missing).
  **Privacy** — it's a copy of contact data in the shared sandbox: keep it minimal (no notes/history),
  clearable on logout/clear-data, and re-derivable from the local DB. Same trust boundary as the
  app's SQLite DB, but a second copy widens the surface slightly (§6.1a).
- **Extension memory with large snapshots (new in Rev 2):** `MSMessagesAppViewController` has tight
  memory/time budgets; a very large contacts snapshot (hundreds+) loaded for the picker could strain
  it. Mitigation: lean rows, client-side search, and — if measured as a problem — a cap
  (most-recently-contacted N) or incremental/indexed format (§6.1a).
- **Pool-vs-attached tension for offline (new in Rev 2):** a pre-minted pool cannot be attached ahead
  of time (attached links are per-contact/per-fields), so an offline send that pops a pooled token
  degrades to the unattached fallback unless the app re-associates it at drain time. This is the core
  reason to prefer **pure (a) with a clean offline state** for v1 (§5.2, DECISION 2b).
- **Recipient-identity product decision:** the attached v1 flow requires the sender to **tap the
  contact** (one tap) — we cannot auto-detect the recipient (opaque UUIDs, §7.0). Confirm the sender
  tapping who they're messaging is acceptable UX (it is one tap, and it removes all work from the
  friend). The unattached fallback still means the contact only appears after the friend answers.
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
   - **2b.** Pure (a) vs (a)+pre-minted fallback pool for offline resilience. *(Rec: pure (a) with a
     clean offline state for v1 — pooled links are generic/unattached, undercutting the attached
     picker; revisit the hybrid later.)*
3. **App Group storage shape** — JSON file(s) in the group container. *(Recommended.)*
   - **3b.** Contacts-snapshot scope & refresh — lean `{ personId, displayName, phone?, email?,
     missingFields }` rows, refreshed on app foreground + contact/profile change, clearable,
     client-side search. *(Recommended: minimal rows keep the extension within memory/time budgets
     and the privacy surface small; refresh-on-foreground bounds staleness acceptably; add a cap /
     incremental format only if a large list is measured to strain the extension.)*
4. **Recipient identity** — **contact-picker attached (v1)**: sender picks the contact, link attaches
   to `personId` and is scoped to `missingFields` (friend never re-identifies); **unattached link is
   the fallback** for recipients not in contacts (create/update in "New and Updated" on answer).
   *(Recommended.)*
   - **4b.** No-name answer handling (unattached fallback only): placeholder-create vs
     hold-for-triage. *(Rec: placeholder-create.)*
5. **Insertion format** — rich `MSMessage` bubble w/ URL vs plain text. *(Rec: rich bubble;
   caption personalized with the picked contact's first name in the attached flow.)*
6. **Target/display name** — Xcode target `DunbarMessages`, drawer display "Dunbar". *(Rec.)*
7. **Ship gate** — confirm the Cloudflare `MINT_API_SECRET` backend is live for `1.2.0` (else the
   extension mints links that won't resolve).
