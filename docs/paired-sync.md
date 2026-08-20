# Paired sync: phone ↔ Mac

How a paired iPhone and a paired Mac keep one database in step over the LAN — the transport, the
decision each pass makes, and the invariants that are load-bearing enough that breaking one loses
data rather than merely wasting bandwidth.

Read this before changing anything under `src/lib/paired-*`, `src/lib/db-handoff.ts`,
`src/lib/full-db-*`, `src/hooks/use-paired-call-home.ts`, or the desktop's `lib/dbServe.js` /
`lib/appdb.js`. Three shipped fixes in this subsystem exist because a plausible-looking change was
made without one; the third of them was a data-loss bug.

> [!WARNING]
> **The one that loses data.** The in-memory "we already merged that body" memo is bound to a scope
> — database generation + `pairedAt` + token. If you widen that scope, remove it, or add a route
> that replaces the database without announcing it through `noteLocalDatabaseReplaced()`, a phone
> that has been erased can push its **empty** database over the Mac's good copy, and
> `hydrateFromBytes` applies it wholesale. See [Invariant 3](#invariant-3-the-memo-is-scoped-to-the-database-and-pairing-it-describes).

> [!WARNING]
> **The one most likely to be broken next.** A large set of tables rides **no** JSON snapshot and
> crosses to the Mac **only** inside the full-database push. Any optimisation that suppresses the
> push because the snapshot digests match will silently stop delivering them, with no error and no
> visible symptom until someone notices data missing on the Mac. See
> [What rides what](#what-rides-what).

## Shape of the thing

Strictly LAN. There is no cloud relay, no server, and no store-and-forward: if the phone cannot open
a TCP connection to the Mac right now, nothing syncs and nothing is queued for later. A phone on
cellular, on a guest network, or on a VLAN that blocks mDNS syncs **nothing, silently** — the pass
reports `unreachable`, surfaces a throttled notice, and returns.

The Mac is the always-on aggregator (it mines Messages, WhatsApp, Calendar and Contacts into its own
copy). The phone is the initiator: every pass starts on the phone, because a foreground transition
is the only reliable trigger iOS gives us. The Mac never reaches out.

## Discovery and addressing

The desktop advertises `_dunbarsync._tcp` on the local network, carrying its port and session token
in the TXT record. It registers through **Apple's own responder** by spawning `/usr/bin/dns-sd -R`
as a managed child process, and treats the registration as real only when that child prints
`Name now registered and active` (default ceiling: 8s). The pure-JS `bonjour-service` responder is
kept strictly as a fallback for hosts without `dns-sd`, because on macOS it loses the fight for UDP
5353 against the system `mDNSResponder` and reports a happy `up` event while advertising nothing the
phone can see. Before registering, the desktop `pkill`s any `dns-sd -R … _dunbarsync._tcp` orphaned
by a previous crash, so the network never carries two records with one pointing at a dead port
(`lib/mdnsAdvertise.js`).

The phone prefers the stored `last_known_host` / `last_known_port` from its `paired_desktop` row and
falls back to browsing. To keep the fast path working, the desktop persists the port it actually
bound to `userData/sync-server-port` (mode `0600`) on **every** successful bind, not only when it
changes — a write skipped because "the port didn't move" is indistinguishable from a file that was
never created, and the latter is how a pairing quietly loses its port (`lib/syncPort.js`). A bound
port at or above 49152 sits in the OS ephemeral range and can be squatted by any process while
Dunbar is closed, so the file is a strong hint, never a guarantee; mDNS is what closes that gap.

## The wire

| Endpoint | Method | Size | What it is |
| --- | --- | --- | --- |
| `/sync-digest.json` | GET | ~90 bytes | The cheap probe. `{ dv, v, digest }`, where `digest` may be `null`. |
| `/sync-snapshot.json` | GET | ~23.9MB | The Mac's view of the shared tables, as the same versioned JSON envelope the phone produces. |
| `/sync-push` | POST | ~20.6MB | The phone's whole SQLite file. Capped at 256MB server-side. |
| `/db.sqlite` | GET | — | Legacy: the phone serving *its* bytes for the Mac to pull. |
| `/sync-converge` | GET | — | Legacy: the phone asking the Mac to come and pull. |

All five are token-guarded on the same LAN session.

**The digest** is two 32-bit FNV-1a-style accumulators run over one pass of the body, concatenated
and with the character length folded in, rendered as `95615865-54f82509-10ec00b`. It is deliberately
not cryptographic — it guards a performance short-circuit against accidental collision on a trusted,
token-guarded channel, not against an adversary — and costs ~18ms over a 17.7MB body. It is
implemented twice, in `src/lib/full-db-wire.ts` and `dunbar-desktop/lib/snapshotDigest.js`, because
the desktop is plain Node and cannot import the phone's TypeScript. Both sides hash the **decoded JS
string** (UTF-16 code units, `Math.imul` to stay in 32-bit integer space and match Hermes), not the
UTF-8 buffer. Both suites pin the same vectors. If they ever drift undetected, the failure mode is a
permanent digest mismatch — a full transfer every pass, which is only the old behaviour — never a
false "unchanged". That asymmetry is the point: `dv` (`SNAPSHOT_DIGEST_VERSION`) is sent alongside
every digest so the phone refuses to compare across algorithm versions at all.

`/sync-push` is the **durable** return leg and the preferred one. It is an outbound transfer that
completes inside the active foreground, before iOS can suspend the app. The legacy alternative — the
phone stands up its own LAN server and asks the Mac to pull — is fragile exactly because the phone
is passive during it: if the screen auto-locks or the user switches away, the native TCP server goes
dark mid-transfer and the Mac's pull times out. The push path holds a wake lock and cues the user
anyway, but the real fix was making the transfer outbound. Keep `/sync-converge` as a fallback only
for desktops too old to answer `/sync-push` with anything but a 404.

## One pass, end to end

`runPairedCallHome` in `src/lib/paired-callhome.ts` is the whole sequence. Every side effect is
injectable so the pass is testable without a live desktop.

```mermaid
flowchart TD
    A["AppState → active<br/>(or cold start)"] --> B{"foregroundDueForSync()<br/>use-paired-call-home.ts"}
    B -->|"under 2 min, no local edits"| Z1["skip"]
    B -->|due| C["scope = dbGeneration + pairedAt + token"]
    C --> D{"scope changed?"}
    D -->|yes| E["discard memo, watermark,<br/>backoff, digest mirror"]
    D -->|no| F
    E --> F["hydrate persisted digest<br/>(first pass of session only)"]
    F --> G{"unreachable backoff armed<br/>and nothing to push?"}
    G -->|yes| Z2["unreachable"]
    G -->|no| H["reachability probe (~3s)"]
    H -->|absent| Z3["unreachable<br/>KEEP the memo"]
    H -->|found| I{"offer digest to<br/>/sync-digest.json"}
    I -->|"Mac's digest differs"| J["pull ~23.9MB → parse →<br/>read local → merge"]
    I -->|"Mac's digest = ours"| K{"local counter moved<br/>since last merge?"}
    K -->|no| Z4["unchanged<br/>~90 bytes, done"]
    K -->|yes| L["push ~20.6MB<br/>WITHOUT pulling"]
    L --> M["re-baseline watermark<br/>onto carried version"]
    J --> N["decideSyncAction()<br/>paired-sync.ts"]
    N -->|prompt-conflicts / prompt-enrichment| O["navigate to import.tsx<br/>INVALIDATE memo"]
    N -->|noop| P["remember digest"]
    N -->|auto-apply| Q["commit union locally"]
    Q --> R{"peerNeedsOurSnapshot<br/>OR relay rows moved?"}
    R -->|no| S["skip return leg"]
    R -->|yes| T["push ~20.6MB"]
```

### The trigger

`foregroundDueForSync()` (`src/hooks/use-paired-call-home.ts`) throttles foreground re-entry to once
per two minutes. Cold start always syncs; manual sync and the review surface bypass the hook
entirely. Two things beat the throttle: unpushed local edits, and never having synced.

The throttle reads the **user-data counter**, not the UI store version, and that distinction is the
whole reason it works. The UI version is bumped by the pass's own bookkeeping — the `last_synced_at`
stamp, the persisted digest write, relay cursor churn, plus the native change-listener echo of each
— so it had already moved by the time the next foreground read it. The gate reported "pending local
edits" on essentially every re-entry, the throttle never held, and an app-switcher glance re-ran the
full pass: probe, pull, merge, apply, push.

### The decision

`decideSyncAction` in **`src/lib/paired-sync.ts`** (not `paired-callhome.ts`) is a pure function of
four booleans. Its priority order is deliberate and the first rule is the non-obvious one:

```ts
if (input.paired && input.hasConflicts) return 'prompt-conflicts';
if (input.emptyDelta) return 'noop';
if (!input.paired) return 'full-preview';
if (input.hasEnrichment) return 'prompt-enrichment';
return 'auto-apply';
```

A blocking circle conflict is decided **before** the empty-delta short-circuit. If `emptyDelta` ran
first, a true conflict — both devices pinned the same friend to different circles — could be hidden
as a `noop` whenever the deterministic merge happened to land on the local circle, silently keeping
one side's answer to a question only a human can settle.

"Blocking" is narrower than "the merge surfaced a conflict". `hasBlockingCircleConflict` treats a
conflict as blocking only when `suggested` is `null`. A non-null `suggested` means exactly one device
pinned the friend, which is a one-sided move with an unambiguous winner; prompting for it would
strand a desktop-only circle move behind a review screen, or drop it entirely as a `noop` when it
resolves back to the phone's own circle.

> [!IMPORTANT]
> **None of this gates manual sync**, and that is the escape hatch worth knowing when someone reports
> data missing on one device. Settings ▸ Sync devices (`src/app/import.tsx`) calls the **uncached**
> `computeDeviceSync` — so it always pulls the whole body, never offering a digest — and then commits
> the union unconditionally through `commitDeviceSync`, consulting neither `hasSnapshotDelta` nor
> `decideSyncAction`. Circle conflicts route to the resolver first, but the apply itself happens on
> every path. So "ask them to run a manual sync" is always a correct answer: it bypasses the memo, the
> digest probe and the empty-delta short-circuit in one step. It is also why a gate bug here degrades
> to "the automatic pass is lossy" rather than "the data can never cross".

## What rides what

This is the single most important table in this document. **Some data rides `DbSnapshot` and some
does not**, and the difference is invisible at the call site.

### Carried by `/sync-snapshot.json` (and therefore by the digest)

`people` · `suppressed_identities` · `touchpoints` · `circles` · `settings` · `contact_points` ·
`relationships` · `person_tags` · `shared_circles` · `shared_circle_members`

Ten tables. These are what `db-merge.ts` unions, what the digest hashes, and what both
`peerNeedsOurSnapshot` and `hasSnapshotDelta` compare.

### Stripped from the snapshot body: `DEVICE_LOCAL_SETTING_KEYS`

`settings` syncs as a table, but ten keys and one prefix inside it do not
(`src/data/device-local-settings.ts`, mirrored at `dunbar-desktop/lib/deviceLocalSettings.js`).
They are per-device cursors — `app_run_count`, the calendar walk cursors, `contacts_last_sync`,
`info_requests_last_pull`, `last_nudge_variant`, `shared_circle_last_pull:<id>`.

Two mechanisms read this list and they fix two **different** failures. The gate stops these writes
advancing `userDataVersion`. The body exclusion stops them changing the **digest**. Excluding them
from the gate alone left the phone correctly armed while the Mac served a digest that never matched:
the rows still travelled in the body, `hydrateFromBytes` adopted them wholesale, and
`info_requests_last_pull` advances on every foreground — so each push moved the Mac's digest away
from the value the phone had just memoised, forever.

> [!IMPORTANT]
> The two lists **must** stay identical. If one side omits a key from the body and the other
> includes it, that row becomes a permanent one-sided difference and `hasSnapshotDelta` never reads
> empty again. Both suites pin the same sorted vector so adding a key on one side alone fails that
> side's tests immediately.

### Excluded from the change counter: `BOOKKEEPING_TABLES`

`paired_desktop` · `import_events` · `shared_circle_op_cursors` · `shared_circle_outbox`
(`src/data/store.ts`)

A write here says nothing about whether the user changed data a sync must carry, so it must not
advance `userDataVersion`. This is load-bearing: `updatePairedDesktopConnection` stamps
`last_synced_at` on **every** pass, so if that moved the signal the phone would re-pull ~23.9MB on
every idle sync. Note that `shared_circle_op_cursors` and `shared_circle_outbox` are housed in their
own tables *precisely* so they can be classified by table name — the only thing the native change
hook reports — rather than depending on a suppression scope a late-delivered iOS change event can
outlast.

**Why `info_requests` is deliberately not on this list**, even though it also carries a poll cursor
that advances on a schedule the user did not drive. The table is TABLE-granular and the change hook
reports only a table name, so listing `info_requests` would suppress an arriving **answer** as well
as the cursor — and because that table rides no snapshot, the full-database push is the only thing
that would ever carry the answer to the Mac. Suppressing the trigger would therefore mean the answer
never earns the push that delivers it. The cursor write is instead credited at write time, through a
column-scoped `runWhileStampingInfoRequestPollCursor` whose caller is obliged to write nothing but
`checked_at`. Suppressing a *trigger* is not withholding a *row*: what a push contains is unchanged,
only whether the cursor write earns one. This is the general shape of the problem in this
subsystem — reach for the narrowest scope that describes the write, and check what transport the
table has before you suppress anything about it.

### The trap: carried ONLY by the full-database push

`info_requests` · `place_coords` · `daily_skips` · `new_friends` · `group_circles` ·
`group_circle_members` · `shared_circle_contributions` · `shared_circle_evictions`

These ride no JSON snapshot at all. `POST /sync-push` sends the raw SQLite file and
`hydrateFromBytes` adopts those bytes wholesale (`db = new SQL.Database(...)`), so every table in
the phone's file crosses. **That is their only transport to the Mac.**

> [!WARNING]
> A snapshot-digest comparison is **structurally blind** to all eight. If you add a rule like "the
> digests match, so skip the push", these tables stop crossing — permanently, silently, with no
> error anywhere. The existing code already had to solve this once: the relay tables
> (`shared_circle_contributions`, `shared_circle_evictions`) are protected by a separate
> **fingerprint** watermark (`readRelayRowFingerprint`, counts + sum + max of `updated_at`) compared
> against the last push the Mac *accepted*, precisely because the snapshot gate could not see them.
> An unreadable fingerprint returns `''`, which is treated as **unknown**, and unknown resolves to
> "push" — because the alternative is skipping an upload on the strength of a read that failed. The
> other six tables have no such guard; they are protected only by the fact that nothing currently
> suppresses a push on snapshot equality alone.

## The three invariants, and why each exists

Anyone can read the branches. What you cannot recover from the code alone is why they are shaped
this way, so each of these is stated with the failure it prevents.

### Invariant 1: a push happens only when the Mac actually lacks something (1.4.23)

`4bfd109`, shipped in 1.4.23.

`auto-apply` only means the union differs from **our** database, which is equally true when the
change came entirely *from* the Mac. In that very common case the union already equals what the Mac
served, and the return leg would upload ~20MB carrying nothing new. The push is now gated on two
independent conditions, either of which is sufficient:

1. `peerNeedsOurSnapshot(remote, merged)` — compares the Mac's own body against the union, both
   reduced to their **wire** view (device-local settings stripped), so it is true exactly when the
   upload would tell the Mac something.
2. The relay fingerprint moved since the last accepted push, or no push has succeeded this session.

Condition 2 is not redundant. Without it this would have been a snapshot-only gate, and the pooled
shared-circle contributions would have quietly stopped reaching the Mac — see the warning above.
The module-scoped watermark dies on relaunch, so the first push of every session goes out
unconditionally. That is the deliberate direction to be wrong in: a redundant push is wasteful, a
skipped one loses data.

> [!NOTE]
> `peerNeedsOurSnapshot` compares all ten snapshot tables via `snapshotsDiffer`, and `hasSnapshotDelta`
> in `paired-sync.ts`, which feeds `emptyDelta`, now enumerates the same ten. It omitted `person_tags`
> until 1.5.0, so a pass whose only incoming change was a tag resolved to `noop` and — because that is
> the branch which does not commit — dropped the tag entirely. The two lists are mirrors; a new snapshot
> table belongs in both.

### Invariant 2: a digest-matched pass still performs the return-leg push (1.4.24)

`e1d7ade`, shipped in 1.4.24.

Originally the short-circuit required **both** a matching remote digest **and** an unmoved local
counter, so a purely local edit forced a full ~23.9MB re-download of rows the phone already held.
Measured: five of twenty-one pulls over a 21-hour window, about a quarter of all pull traffic.

The insight is that these are **two independent facts gating two different halves of the pass**:

- The **remote** digest gates the **download**. A matching digest is itself proof that we already
  merged that exact body, so the union of it and our database *is* our database. There is nothing to
  learn, and re-pulling can only reproduce what we hold.
- The **local** counter gates the **upload**, separately.

So a matching digest with a moved counter means "skip the download, still do the upload". That push
is deliberately **not** gated on `peerNeedsOurSnapshot`: that predicate needs the remote body to
compare against, which is exactly what we just declined to download. It would also be redundant — a
body we already merged, plus a counter that has moved since, *is* the definition of the Mac being
behind us.

Correctness rests on the skip being adjudicated by the **peer in the current pass**. The Mac names
its live digest; a Mac that has moved answers differently and we pull. That is what makes a stale
memo harmless: it can withhold nothing, only fail to save work. It is also why an `unreachable` pass
deliberately does **not** clear the memo — nothing happened, so what the memo records is still true,
and clearing it cost the whole session (the persisted digest is re-hydrated at most once per
session, so it could never refill).

### Invariant 3: the memo is scoped to the database and pairing it describes

`0c45b2b`, shipped in 1.4.25. **This is the one that prevents data loss.**

Invariant 2 let a matching remote digest skip the pull on its own, on the strength of an in-memory
memo. That memo is module-scoped, and the two routes that falsify it cannot reach module state:
`resetDatabaseSync()` (Settings ▸ Reset app) and `clearPairedDesktop()` (Settings ▸ Unpair) clear the
*persisted* digest but not the memo, and neither reloads the JS bundle.

The sequence that lost data:

1. Erase all data (or unpair), then pair to the same Mac again.
2. A foreground call-home fires in the window **before** `import.tsx` reaches
   `seedMergedDigestForFreshPair`.
3. It finds the stale memo matching the Mac's unchanged digest, so it **skips the pull**.
4. It sees the counter moved by the re-seed, so it takes the `pushed-only` branch.
5. It hands the Mac the **wiped** database, which `hydrateFromBytes` applies wholesale.

Under 1.4.23 the moved counter had incidentally forced a pull, and the merge protected the Mac.
Relaxing the gate removed that accidental protection.

The fix names what the memo actually claims. It does not say "digest D exists" — it says **this
database is the merge of the body that digests to D, as agreed with this Mac**. So it is bound to
that scope:

```ts
function memoScope(paired: PairedDesktop): string {
  return `${readLocalDbGeneration()}\u0000${paired.pairedAt}\u0000${paired.token}`;
}
```

Each component earns its place. `readLocalDbGeneration()` covers the erase itself, announced through
a dependency-free counter that both `resetDatabaseSync` and `installDatabaseBytes` bump.
`pairedAt` is load-bearing rather than decorative: the LAN token is the desktop's and is **stable
across a re-pair to the same Mac**, so the pairing timestamp is the only field that distinguishes
"still the pairing we merged under" from "paired again since". The token distinguishes a different
Mac.

> [!IMPORTANT]
> The design is **self-enforcing**, and that is the property to preserve. Erase, unpair-then-re-pair
> to the same Mac, and pairing to a different Mac each move the scope on their own. No call site has
> to remember to clear anything, and a future wipe route inherits the invalidation for free — as
> long as it announces itself through `noteLocalDatabaseReplaced()`. Do not replace this with
> explicit clearing at the erase and unpair call sites; that is exactly the arrangement that failed.

Being wrong here is one-directional: a changed scope costs one full pull. Wasteful, never
destructive.

The invariants are pinned by tests in `src/lib/paired-callhome.test.ts` under
*"the memo is scoped to the database and pairing it describes"* — that it does not skip the pull
after an erase and re-pair in the same JS session, nor after an unpair and re-pair to the same Mac;
that it re-arms as soon as the fresh pairing seeds its own digest so a re-pair costs exactly one
pull; and that it refuses to arm a memo it cannot scope.

## The watermark, and why it is re-seated

`rememberMergedPayload` is handed `versionBefore` — the counter as it stood before the pull — which
is only the right watermark if the pass's own apply moved the counter by exactly zero. That is what
the suppression scopes in `store.ts` are for, and the whole class of bug `reseatMergedWatermark`
guards against is one of them failing to cover a write. A device sat for days at
`version now 48409, last merged at 24205` — a gap of exactly one apply's worth of rows — re-pulling
~23.9MB every foreground because the watermark was permanently one apply behind and nothing ever
closed it.

There are **two** legitimate reasons the counter can end up ahead, and only one is suppression
leaking:

1. **The sync's own rows leaked past suppression.** Bounded by `getSuppressedRowTotal()`, which
   counts only rows written inside a suppression scope.
2. **Local writes were carried up by this pass's push.** The row bound structurally cannot cover
   this. A cold start's `initDatabaseSync()` repairs run outside every suppression scope, correctly
   advance the counter, and are correctly pushed up by the pass they force — but re-pairing the memo
   with `versionBefore` compared `version 6` against `last merged 0` on the very next pass and
   re-pulled ~23.9MB to carry rows already delivered. Forever.

`carriedVersion` closes reason 2: a **successful** push means the Mac has hydrated our whole database
as of that version, so every local write up to it is on the Mac. That is not a relaxation of the
safety property — it is the same property stated against what the Mac actually received rather than
against what the sync itself wrote. A failed push, or the legacy pull fallback (which the Mac
completes on its own schedule), carries nothing we can claim, so the watermark stays put and the
next pass retries.

## Cost model

Numbers from real device captures. They are here so you can tell whether a change helped.

A push totalling **7911ms** breaks down as:

| Phase | Time | Share |
| --- | --- | --- |
| Receive (20.6MB at 3.00MB/s, Mac's event loop idle) | 6560ms | 83% |
| Hydrate | 1182ms | 15% |
| Headers | 166ms | 2% |
| Backup write | 2.3ms | <1% |

Hydrate is dominated by `restoreRelayRegistry` (819ms) and the post-hydrate digest refill (251ms).
The receive phase is the wire, not the Mac — its event loop was idle throughout — so optimising the
Mac's hydrate work attacks 15% of the problem.

**Pulls cost roughly twice what pushes do**: 287MB against 145MB in one evening session. That session
predates the digest warm below, which removes one full pull per desktop restart — so treat the ratio
as the pre-warm baseline rather than the current one, and re-measure before optimising against it.

Two structural facts drove the pull volume. The first is now closed, and it is worth understanding
why it cost what it did, because the shape recurs:

- The desktop's `snapshotDigestCache` is module-scoped and starts empty at every launch. It is filled
  only inside `readSnapshotJson()` — which happens when serving `/sync-snapshot.json`, and in the
  deliberate "quiet" refill at the end of `hydrateFromBytes`. So the first probe after any desktop
  restart used to answer `digest: null`, and a `null` is not "no change": `parseSnapshotDigest`
  collapses it to *learned nothing*, the pass falls through to a full 23.9MB pull, and the pull is
  what finally filled the cache. Every desktop restart bought one whole transfer, however converged
  the two sides already were — the cache could only be populated by the work it existed to avoid.

  Desktop `0f324e4` warms the cache **before the sync server binds**, so no probe can observe the
  empty state. Measured on a live launch: the warm cost **263ms**, the first probe served a real
  digest (`1fd03f8-431e84f4-16d6dc4`), and the pass that followed moved no snapshot and no push at
  all — ~90-byte probes only, against 23.9MB for the same launch before. The 263ms is not free, and
  the startup path is the only place it can go: it must not land on the probe, for the reason the
  next point ends on.

- The cache is keyed by a stamp including `dbGeneration`, which every hydrate bumps. Before the quiet
  refill existed, the cycle was: snapshot served (cache filled) → push → hydrate (cache dropped) →
  next probe answers `null` → full transfer again, every pass, with the phone's gate armed the whole
  time and nothing to match against. The refill inside the push is what breaks that; it is safe there
  because the push path has just written a ~17MB image to disk, so one more ~157ms serialize is noise
  — and it keeps the cost off the latency-sensitive probe, which must **never** serialize.

The rest of that stamp is `total_changes()` and `PRAGMA schema_version` (`snapshotStateStamp` in
`dunbar-desktop/lib/appdb.js`), and the first of those is much broader than it looks: SQLite counts
every row written on that connection since it opened, **anywhere in the database**. So the cache misses
on *any* Mac-side write, not merely on a change to the ten snapshot tables — a calendar walk cursor or
a `contacts_last_sync` stamp invalidates it just as surely as a new touchpoint, even though those rows
are stripped from the body and cannot move the digest itself. That makes it the dominant invalidation
path in normal use, and while it costs pull volume it is also what lets a stale phone recover: a miss
answers `digest: null`, `parseSnapshotDigest` collapses that to "learned nothing", and the pass falls
through to a full pull that re-merges. Any gate bug that strands incoming rows is therefore
self-healing on the Mac's next write of any kind — which for a Mac still mining Messages is the next
pass or two.

The Mac writes a full backup of every received push to
`~/Library/Application Support/Dunbar/backups/` before hydrating, retaining 5. This is the only way
back from a bad hydrate, and at 2.3ms it is the cheapest insurance in the system. Do not remove it.

## Why the imported-touchpoint reconcile runs twice

`reconcileImportedTouchpoints()` runs in **two** places, and the second one exists for a reason worth
keeping.

`initDatabaseSync()` calls it synchronously during the first render's `useState` initializer
(`src/data/init.ts`), which is strictly before both the foreground maintenance cascade and the first
paired call-home pull. On its own that ordering cost a whole extra push per affected cold start: any
interaction arriving *after* it — a device-sync merge, a re-import, a contacts re-sync, or a redate
from the Mac's own iMessage ingest — stayed unreconciled until the **next** cold start, and the
redate then crossed on a push of its own. One captured push moved 20,664,320 bytes in 8,024ms to
deliver exactly two `occurred_at` redates, both onto values `lastContactAt` had already taken in the
previous push.

So the pass now runs **again at the tail of the foreground cascade** (`src/app/_layout.tsx`), after
that foreground's writers and before `whenChangeEventsSettle()`, which lets the redate ride the push
the move itself already earned.

> [!IMPORTANT]
> Two properties make the second call safe, and a change to either breaks it. It **reorders** a write
> and never withholds one — the same rows cross, one pass earlier — so it cannot strand a change. And
> it is **quiet when clean**: it returns 0 without calling `bumpVersion()` when nothing needs repair,
> so a converged database does not dirty the change counter and cannot withhold the digest probe.
> That second property is what makes it safe to run on *every* foreground rather than only at cold
> start, and it is pinned by `paired-callhome.clean-foreground-gate.test.ts`. If you make this pass
> bump unconditionally, every foreground will re-pull ~23.9MB.

## Known gaps

Recorded as known rather than described as if correct.

**`person_tags` has no delete tombstone.** `mergePersonTags` (`db-merge.ts`) is a pure union keyed on
`(personId, normalizedKey)` and `removeTag` (`src/data/repository.ts`) is a hard `DELETE`, so a
snapshot comparison cannot distinguish "this device deleted the tag" from "the peer added it" — the
two states are identical from the merge's point of view. The union therefore re-adopts a tag the user
deleted here while the peer still holds it, `applyMergedSnapshot` writes it back, and the delete is
gone.

`7701a25` **changed this failure mode rather than introducing it**, with eyes open. Before it, a
tags-only divergence read as an empty delta and resolved to `noop` — which commits nothing and pushes
nothing, then memoises the digest as merged — so a phone-side delete survived locally, never reached
the Mac, and the two devices stayed silently and permanently apart. After it the same pass resolves to
`auto-apply` and converges on the Mac's copy, so the delete can be resurrected instead. Neither
behaviour is correct, and the trade is still the right one: the automatic pass now delivers incoming
tags **at all**, which it had not done since `2b462c2` introduced the call-home, and the resurrection
needs the pull leg to win a race the push branch usually wins — a delete advances the user-data
counter (`person_tags` is not in `BOOKKEEPING_TABLES`), so a digest-matched pass takes `pushed-only`
and the full-database push carries the deletion wholesale. Reasoned from the merge semantics and the
branch structure, not reproduced on a device.

The real fix is a tombstone, in the shape this codebase already uses twice: a durable "deleted, at
this time" mark the union can actually see, as `suppressed_identities` does for identities and the
grow-only `shared_circle_deleted:<id>` settings keys do for shared circles. Until one exists, tag
deletion between paired devices is settled by whichever leg of the next pass happens to run first
rather than by convergence.

The gap that previously stood here — `hasSnapshotDelta` omitting `person_tags` — is fixed; see the
note under [Invariant 1](#invariant-1-a-push-happens-only-when-the-mac-actually-lacks-something-1423)
and the end-to-end pins in `src/lib/paired-callhome.person-tags-delta.test.ts`.

## Debugging

Desktop logs go to `/tmp/dunbar-logs/` (one timestamped file per run, `/tmp/dunbar-cal.log` symlinks
to the current one); use `DUNBAR_DEBUG=1 npm run start:log` for the verbose diagnostics. Never launch
with `npm start | tee`, which truncates the previous run's evidence.

The phone can report **why** its gate decided what it did, over the sync request itself, because the
phone's console is not observable in this workflow and the desktop terminal is. `X-Dunbar-Sync-Debug`
carries a compact line — `fg=2; def=0; gate=withheld; v=41; merged=39; job=<name>:<delta>;
tbl=<table>:<count>` — that `dunbar-desktop/lib/clientIdentity.js` logs once per pass.

> [!IMPORTANT]
> The header is gated behind `isDebugLoggingEnabled()` (`DUNBAR_DEBUG`), so a production build sends
> nothing at all. The gate lives in `syncDebugValue()` rather than only in `syncDebugHeaders()`
> specifically so the raw-socket push head — which takes a bare string, not a header object — is
> gated by construction and cannot attach it by forgetting to ask. It is also empty on web, because a
> non-safelisted request header turns every cross-origin sync `fetch` into a preflighted one and the
> desktop's LAN server answers 404 to the `OPTIONS`.

That same safelisting constraint governs `X-Dunbar-Client`, the separate identity header
`clientIdentity.js` reads. The app view can **never** send it — attaching a non-safelisted header
would preflight every cross-origin sync `fetch`, and the LAN server answers 404 to the `OPTIONS`, so
sync would stop rather than degrade. The desktop used to read an absent identity as *the phone
changed bundles*; it no longer does, because absence is the permanent, correct state for one of the
two clients rather than evidence about either.

Read `gate=`, `v=` and `merged=` together: `gate=withheld` now means only that the memo was
genuinely cold (first-ever pairing, or a relaunch with nothing persisted). Whether the phone also
owed an **upload** is the separate `v=` versus `merged=` comparison, and no desktop-side observation
can recover it — both look like a probe arriving.

## Changing this safely

Before you ship a change here, answer these:

- **Does it let a push be skipped?** Then say which of the eight push-only tables it would stop
  delivering, and how you know it does not. Snapshot equality does not answer this.
- **Does it touch the memo, the scope, or the watermark?** Re-read
  [Invariant 3](#invariant-3-the-memo-is-scoped-to-the-database-and-pairing-it-describes). The
  failure mode is silent data loss on the Mac, not a slow sync.
- **Does it add a route that replaces the database?** It must call `noteLocalDatabaseReplaced()`.
- **Does it add a `settings` key written on a schedule the user did not drive?** It probably belongs
  in `DEVICE_LOCAL_SETTING_KEYS` — and then in the desktop's mirror, in the same change.
- **Does it add a table?** Decide explicitly whether it rides the snapshot, and if not, note that the
  push is its only transport.
- **Which direction does being wrong point?** Every gate in this subsystem is deliberately biased
  toward doing redundant work rather than skipping necessary work. Preserve that bias: an unreadable
  relay fingerprint means push, an unprovable digest means pull, an unknown scope means one full
  pull. If your change makes an unknown resolve to "skip", it is wrong.

## See also

- [`architecture.md`](architecture.md) — where this sits in the wider app.
- [`paired-sync-plan.md`](paired-sync-plan.md) — the original design plan. Historical: it predates
  the digest probe, the durable push and all three invariants above, and describes some things that
  were never built that way. Use it for intent, not for behaviour.
- [`../../dunbar-desktop/AGENTS.md`](../../dunbar-desktop/AGENTS.md) — the desktop shell, its two
  SQLite layers, and the `lib/` map.
