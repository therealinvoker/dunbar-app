# Paired Devices — Automatic Desktop → Phone Sync (Technical Plan)

> Status: **PLAN / RESEARCH ONLY — not implemented.** Untracked artifact for review. No code changed.

## 1. Goal & data flow

After a user runs a device sync, offer **"Keep devices paired? (Yes / No, default Yes)"**. Once paired,
the phone stays up to date with the desktop **automatically**, without re‑scanning a QR each time.

**One data flow:**

```
connected sources ──▶ desktop (self-update poll) ──▶ phone (call-home on open)
 (chat.db, WhatsApp,      always-on aggregator          pulls from desktop only
  Calendar, Contacts)     updates its OWN DB            merges + previews + applies
```

The **desktop is the always‑on aggregator**: with Full Disk Access it periodically self‑updates its
own DB from the local sources it's connected to. The **phone pulls from the desktop** whenever the phone
app becomes active. There is no phone→desktop background push and no cloud relay. "Automatic" means
**"whenever the phone app is open"** — that is the one reliable iOS trigger, and we say so plainly.

---

## 2. Current architecture (recap — real refs)

- **Merge engine** — `dunbar-app/src/lib/db-merge.ts` → `mergeDatabases(local, remote, resolution?)`.
  Pure, deterministic, idempotent, order‑independent whole‑DB **snapshot union**. Already handles:
  identity grouping (union‑find on `phone:`/`email:`/`namesrc:`/`id:`), field‑merge by recency
  (`recencyOf` = `max(infoUpdatedAt, createdAt)`), note concatenation, time‑aware hidden/restore
  (`resolveHiddenState` via `people.hiddenAt`/`restoredAt` + grow‑only `suppressed_identities` union),
  sticky touchpoint tombstones (`touchpoints.demotedAt`, `minNullable`), demote‑aware anchors
  (`demotedLastContactAt`), contact points / relationships dedupe, and **surfaces circle disagreements**
  as `CircleConflict`s (never silently resolved).
- **Snapshot / apply** — `dunbar-app/src/lib/sync-devices.ts`: `readLocalSnapshot()` /
  `readLocalSnapshotJson()`, `SYNC_SNAPSHOT_VERSION = 2` (field‑tolerant `parseSnapshotPayload`),
  `applyMergedSnapshot()` (one transaction, upsert + delete only dedupe‑absorbed rows, `bumpVersion()`).
  `db-handoff.ts` splits the work into `computeDeviceMerge` (pure dry‑run) and `commitDeviceSync`
  (heavy write) — exactly the dry‑run/apply split this design needs.
- **LAN transport** — phone server `full-db-server.native.ts` (native‑only; not OTA‑safe), desktop
  server/client `dunbar-desktop/lib/dbServe.js` / `dbSync.js`, wire contract `full-db-wire.ts`
  (`/sync-snapshot.json`, `/db.sqlite`, `/sync-converge`, token in query). QR/deep‑link
  `dunbar://import?…&mode=syncdevices&hosts=…`; **mDNS `_dunbarsync._tcp`** reachability fallback
  (`mdns-discovery.native.ts` + desktop `mdnsAdvertise.js`). Desktop already runs a **reusable** server
  with a **persisted token** (`main.js` `ensureReusableSyncServer`, `userData/sync-session-token`).
- **Sync UI** — phone `src/app/import.tsx` (builds the post‑sync summary + `CircleConflictResolver` /
  `CircleStructureChoice`), `src/app/sync-devices.tsx`, `src/app/(tabs)/settings.tsx` (the "Sync
  devices" entry), desktop `DesktopSyncBridge.tsx`.
- **Existing desktop detection to reuse** — `dunbar-desktop/lib/chatdbCandidates.js`,
  `whatsappCandidates.js` (mine Messages `chat.db` / WhatsApp), and the **MCP write path**
  (`mcpWriteBridge.js` → app‑view `window.__dunbarCreateFriend`/`__dunbarUpdateFriend`, serialized via
  `writeQueue.js`). **Today these writes only reach the phone on a manual sync** — this plan adds the
  periodic self‑update and the phone call‑home.
- **Heavy Assistant extraction stays manual** — the LLM family/birthday/relationship extraction
  (fm‑extractor / MLX, `assistantJob.js`) is the manual **"Discover"** action and must **not** go on any
  timer.

---

## 3. Desktop self‑update poll (mechanism A)

The Mac app is always on and, with Full Disk Access, reads its connected local sources and updates its
**own** desktop DB — cheaply and incrementally.

- **Sources**: Messages `chat.db` (iMessage/SMS), WhatsApp, Calendar, macOS Contacts.
- **Incremental + cursor‑based**: persist a per‑source cursor (max `ROWID` / max date) so each pass
  reads only NEW rows. Cheap SQLite reads → negligible CPU/battery.
- **Derives** (the cheap stuff only): friend **interactions** (touchpoints / last‑contacted), **new
  contacts**, and **edits to existing contacts**. Writes go through the existing repository write path
  (reuse `mcpWriteBridge.js` forwarding + `writeQueue` mutex so a poll can't race a `hydrateFromBytes`).
- **Cadence**: on app launch, on window focus, and on system wake, **plus** a light incremental poll
  every **~15–30 min** while running. *Nicer option:* watch `chat.db-wal` and run a **debounced (~30 s)**
  pass for near‑real‑time — same cheap derivation, just event‑driven.
- **Explicitly NOT on the timer**: the heavy Assistant LLM extraction ("Discover") stays manual. Its
  output still syncs to the phone once the user runs Discover — it just isn't auto‑generated.

Reuse `chatdbCandidates.js` / `whatsappCandidates.js` for detection and the MCP write path for applying
derived changes to the desktop DB.

---

## 4. Phone call‑home on open (mechanism B)

When the phone app becomes active (`AppState` → `active` — the one reliable iOS trigger):

1. **Connect** to the paired desktop over LAN using the stored last‑known host/port (→ mDNS
   `_dunbarsync._tcp` fallback → prompt to re‑pair if truly unreachable). Pull the desktop's
   `/sync-snapshot.json`.
2. **Dry run**: run `computeDeviceMerge(local, remote)` to compute the categorized delta **without
   committing** (`commitDeviceSync` is the separate apply step).
3. **If the delta is empty** → do nothing (silent). **If non‑empty** → behavior depends on pairing:
   - **Un‑paired or first run**: show the **full preview/confirm** (reuse the summary `import.tsx`
     already builds), then apply on confirm. After the first successful sync, show **"Keep devices
     paired?" (default YES)**.
   - **Paired**: **auto‑apply the unambiguous categories silently** (interactions, new contacts,
     contact edits, avatars, profile, deletions/restores, birthdays, unambiguous circle changes) via
     `commitDeviceSync`, and **only prompt** for the two things that genuinely need a human decision:
     - **circle‑structure conflicts** → today's `CircleConflictResolver` / `CircleStructureChoice`;
     - **data‑enrichment suggestions** (Assistant family/birthdays/relationships) → the existing review.
4. Keep the existing **closed‑loop converge** so the desktop ends holding the same union (the phone is
   the merger; it serves its union and calls the desktop's `/sync-converge`, as today).

Because this runs on open (not on a tight timer), the whole‑DB snapshot transfer cost is acceptable.

---

## 5. Minimal pairing record + UX

Pairing is deliberately **un‑elaborate**: it reuses the **existing** LAN token + QR/deep‑link handshake.
"Pairing" just means **persisting the peer so the phone can reconnect on open without re‑scanning**.

- **What's stored** (phone side): the desktop's **last‑known host/port**, the **existing shared token**,
  and a peer label. mDNS `_dunbarsync._tcp` remains the fallback when the host/port is stale.
- **Where**: a small local `paired_desktop` record **excluded from the sync snapshot** (same posture as
  `import_events` — never crosses a sync). Refresh host/port on every successful connect.
- **Establishing**: on the post‑sync success screen, show **"Keep devices paired?" (default YES)**. On
  Yes, persist the record. From then on the phone auto‑calls‑home on every open.
- **Unpair**: a Settings action that **forgets** the record (stops auto call‑home). Surface simple
  **status** (Paired · last synced …) on the Sync devices / Paired devices settings row.
- **Security**: reuse the current model as‑is (LAN token in the QR). **Future hardening note** (not a
  phase): pin/authenticate the token so a longer‑lived paired token isn't a plain LAN bearer secret.

---

## 6. Sync categories (desktop → phone)

| Category | Source of change | When paired |
|---|---|---|
| Friend interactions — touchpoints / last‑contacted (incl. **demote + tombstone** state) | `chat.db` / WhatsApp / Calendar via self‑update poll | **Auto‑apply** |
| New contacts | macOS Contacts / detection | **Auto‑apply** |
| Edits to existing contacts (name/phone/email/address/notes) | Contacts / MCP write path | **Auto‑apply** |
| Deletions & restores (time‑aware: `hiddenAt`/`restoredAt`, suppression union) | User action on either device | **Auto‑apply** (never silently undo a delete) |
| Avatars / profile photos (contact‑avatar bytes / `photoThumb`) | Contacts / detection | **Auto‑apply** |
| Your own profile / "You" card | User edit | **Auto‑apply** |
| Birthdays & key dates | Contacts (cheap) | **Auto‑apply** |
| Circle changes — membership moves + create/rename/delete/reorder + reach‑out rhythm (cadence) | User action | **Auto‑apply** the unambiguous ones; **PROMPT** on true structure conflicts |
| Data enrichment (Assistant family/birthdays/relationships) | Manual "Discover" | **PROMPT / review** (already user‑reviewed) |

**Explicitly excluded (device‑local, never synced):** import/sync‑history events (`import_events`),
desktop‑only circle‑column grouping, app settings/preferences, shared‑circle relay state. (These are
already excluded from `readSnapshotJson` / `DbSnapshot` today.)

---

## 7. Merge engine reuse + echo avoidance

- **Reuse `db-merge.ts` / `mergeDatabases` UNCHANGED.** It's deterministic, idempotent, order‑independent
  and already implements every row of §6 (including the demote/tombstone handling that prevents the
  ~645‑touchpoint churn). **No op‑log.** The whole‑DB snapshot transfer is fine because sync happens on
  open, not on a tight timer.
- **Echo/loop avoidance** (still matters): a sync triggered by *applying* a remote change must not
  re‑enqueue that same change as a new local update. The closed‑loop converge is already idempotent
  (re‑merging lands on the same union), so guard the trigger so an apply/converge pass doesn't kick off
  another outbound sync of the just‑applied data (a simple "syncing in progress" flag + not treating
  applied rows as local‑origin changes).

### 7.1 Interactions — deterministic, single‑source touchpoint ids (avoid double‑count)

`mergeTouchpoints` (`db-merge.ts:550`) unions touchpoints **by `id`**, so it only dedupes cleanly if the
**same real interaction yields the same id on both devices**. The Mac and the phone see the **same
iMessage account**, so a naïvely‑id'd touchpoint derived independently on each side would double‑count.
Two rules, both enforced by this build:

- **Single‑source derivation**: interaction mining from `chat.db` / WhatsApp is **desktop‑only** (the
  desktop is the designated aggregator). The phone does **not** independently mine the same messages.
- **Deterministic ids**: touchpoints derived from a source message use a **deterministic id** (stable
  hash of `source + message GUID/ROWID`), so even if the same interaction is ever seen twice it collapses
  to one row under the union.

### 7.2 Circle conflicts — a prompt is only truly needed when *both* sides changed

`resolveCircle` (`db-merge.ts:446`) flags **every** cross‑device circle difference as a `CircleConflict`
because the 2‑way snapshot union has **no common ancestor / no per‑assignment timestamp** — it cannot
distinguish "both devices moved the person to different circles" (a real conflict) from "one side moved
them, the other didn't touch them" (should just win). In practice this is rarely a nuisance because the
**desktop self‑update poll never moves people between circles** (circle moves are a human action, almost
always on the phone), so the desktop won't independently contradict the phone. **For this build we keep
`db-merge` unchanged and prompt on any true divergence.** *Future refinement (out of scope, would touch
`db-merge`):* add a `circleUpdatedAt` stamp to auto‑resolve one‑sided moves by recency and prompt only
when both sides changed since the last sync.

---

## 8. Minimal data‑model changes

Two additive, non‑destructive changes (idempotent `CREATE TABLE IF NOT EXISTS` / `ensureColumn`, the
existing migration pattern in `db.ts` `createSchema` and desktop `appdb.js`). **Neither is part of the
sync snapshot.**

- **Phone — `paired_desktop`** (singleton local record; excluded from `DbSnapshot`):

```sql
CREATE TABLE IF NOT EXISTS paired_desktop (
  id              TEXT PRIMARY KEY,     -- constant, e.g. 'desktop'
  last_known_host TEXT,
  last_known_port INTEGER,
  token           TEXT NOT NULL,        -- the existing shared LAN token
  peer_label      TEXT NOT NULL DEFAULT 'your Mac',
  paired_at       INTEGER NOT NULL,
  last_synced_at  INTEGER
);
```

- **Desktop — per‑source cursors** (desktop‑local only; the pattern already exists in `appdb.js`):

```sql
CREATE TABLE IF NOT EXISTS source_cursors (
  source     TEXT PRIMARY KEY,  -- 'imessage' | 'whatsapp' | 'calendar' | 'contacts'
  cursor     TEXT NOT NULL,     -- max ROWID / max date processed
  updated_at INTEGER NOT NULL
);
```

No `SYNC_SNAPSHOT_VERSION` bump is required — the wire payload is unchanged.

---

## 9. Implementation task list

1. **Desktop self‑update poll**: cursor store (`source_cursors`) + an incremental derivation pass over
   `chat.db` / WhatsApp / Calendar / Contacts (reuse `chatdbCandidates.js` / `whatsappCandidates.js`),
   writing via the MCP write path under the `writeQueue` mutex. Wire cadence: launch + window‑focus +
   system‑wake + a ~15–30 min timer (optionally a `chat.db-wal` watcher with a ~30 s debounce). Keep
   Assistant "Discover" off the timer.
2. **Phone pairing record**: `paired_desktop` table + read/write helpers (secure the token as today);
   exclude from `DbSnapshot`.
3. **Phone call‑home on open**: on `AppState` → active, if paired, connect (stored host/port → mDNS
   fallback), pull the snapshot, run `computeDeviceMerge` as a dry run.
4. **Selective apply**: when paired, `commitDeviceSync` the unambiguous categories silently; route
   circle‑structure conflicts to `CircleConflictResolver`/`CircleStructureChoice` and enrichment to the
   existing review. Un‑paired/first‑run → full preview/confirm (reuse the `import.tsx` summary).
5. **"Keep devices paired?" prompt** (default YES) on the post‑sync success screen; persist the record;
   refresh host/port on each successful connect.
6. **Unpair + status** in Settings (forget the record; show Paired · last synced …).
7. **Echo/loop guard**: a "syncing in progress" flag so an apply/converge pass doesn't re‑trigger sync.
8. Keep the existing closed‑loop converge so the desktop converges to the same union.

---

## 10. Decisions (resolved)

1. **Detection cadence** — **Fixed, no user setting.** The desktop self‑update poll runs on
   launch/focus/wake plus the `chat.db-wal` debounce (~30 s) — falling back to a ~15–30 min incremental
   poll where a `-wal` watch isn't available. It stays invisible to the user; there is **no** "check for
   updates" frequency control.
2. **Auto‑apply vs. prompt split** — **Minimal prompting.** When the devices are paired, the phone
   **prompts only** for (a) true **circle‑structure conflicts** (`CircleConflictResolver` /
   `CircleStructureChoice`) and (b) **data‑enrichment suggestions** (Assistant family/birthdays/
   relationships, which the user already reviews). **Everything else auto‑applies silently**, including
   **circle membership moves** and **all contact edits** (name / phone / email / address / notes —
   including a changed primary phone/email). Un‑paired or first‑run still shows the full
   preview/confirm.
