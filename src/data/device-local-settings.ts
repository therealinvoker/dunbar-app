/**
 * PER-DEVICE keys inside the otherwise-synced `settings` table — the single source of truth for which
 * rows are this device's own bookkeeping rather than user data a sync must carry.
 *
 * Two mechanisms read this list, and they answer two different questions:
 *   1. THE GATE — `setSetting`/`deleteSetting` wrap a write to one of these keys in
 *      `runWhileWritingDeviceLocalSetting` so it never advances `userDataVersion` (see `store.ts`). That
 *      stops a cursor from withholding the digest probe on a pass where the user changed nothing.
 *   2. THE BODY — `readLocalSnapshotJson` omits these rows from the snapshot it serves, and the desktop's
 *      `readSnapshotJson` omits the same rows from the body it serves and hashes. That stops a cursor from
 *      changing the DIGEST, which is a completely separate failure from (1) and is not fixed by it.
 *
 * WHY (2) IS NEEDED AT ALL, given (1). Excluding these keys from the gate left the phone's gate correctly
 * ARMED (`version now 7, last merged at 7`) while the desktop still served a digest that never matched, so
 * every idle pass pulled ~23.9MB anyway. The reason is that the rows still travelled: the desktop's digest
 * hashes its whole snapshot body, `hydrateFromBytes` replaces `settings` wholesale from the phone's bytes,
 * and `info_requests_last_pull` advances on EVERY foreground. So each push moved the desktop's digest away
 * from the value the phone had just memoized, and the next pass missed on a digest MISMATCH rather than on
 * the gate — a treadmill that could never settle, because the phone dirtied it again before every pass.
 * Making the body blind to these rows is what stops it: the digest then describes only data both devices
 * are supposed to agree on.
 *
 * Excluding them from the body costs the peer nothing it could use. `mergeSettings` sends every key here
 * through `unionByKey`, which resolves a collision LOCAL-WINS — the shared-circle triad is the only
 * special-cased family and none of these keys is in it — so a device that holds one of these keys has never
 * adopted a peer's value for it. Omitting a row the merge was already obliged to discard removes bytes and
 * digest churn, not information, and `unionByKey` keeps local-only keys, so the row survives the merge on
 * the device that owns it and `hasSnapshotDelta` sees no difference.
 *
 * The one case that was NOT already a no-op is a device MISSING the key: `unionByKey` seeds from remote, so a
 * freshly-installed device used to adopt the peer's cursor — silently fast-forwarding its poll past
 * interactions it had never seen. Excluding the row fixes that too; the byte paths (`installDatabaseBytes`
 * here, `hydrateFromBytes` on the desktop) drop an incoming per-device row for the same reason rather than
 * unioning it.
 *
 * ADMISSION BAR — a key belongs here when bar 1 holds AND EITHER bar 2 or bar 3 does, because wrongly
 * listing a genuinely shared key would both keep real changes out of the gate AND stop them crossing to
 * the peer at all:
 *   1. It is per-device BY CONSTRUCTION: a cursor into, or a count of, something that exists only on this
 *      device (its launch history, its address book, its calendar, its notification rotation). The value is
 *      meaningless on the peer, which is why nothing cross-device reads any of them — each is
 *      module-private to the one module that owns it.
 *   2. CHURN: it advances on a schedule the USER DID NOT DRIVE — a cold start, a timer, a throttle window —
 *      so it can dirty the gate (and the digest) when no user edit happened at all.
 *   3. HARM: adopting the peer's value would be WRONG on this device, not merely wasteful. Bar 2 is an
 *      efficiency argument; bar 3 is a correctness one, and either is sufficient. The one key admitted on
 *      bar 3 is `location_priming_declined` — see its entry.
 *
 * DELIBERATELY NOT HERE: one-shot flags driven by a user action (`cal_perm`, `cal_backfill_done`,
 * `connected_cal_google`, `anon_id`) — they fail bar 2, and `setSetting`'s identical-value guard already
 * makes re-asserting them free. They also fail bar 3: unlike a location decision, none of them gates a
 * ONE-SHOT OS prompt that the adopting device still holds unspent. Also `contact_snapshot_ids`: it is
 * per-device, but it only writes when the address book's membership actually moved, and that same change
 * imports `people` rows which MUST dirty the gate — so listing it would buy nothing and only widen the
 * carve-out.
 *
 * SEEDING IS THE REAL DISCRIMINATOR, and it is what decides whether a key on this list is exposed at
 * all. Local-wins already protects any key a fresh install SEEDS (`SETTINGS_DEFAULTS` in `data/seed.ts`,
 * written by `seedIfNeeded` inside `initDatabaseSync` before the router renders, so strictly before any
 * merge): the device holds its own value and `unionByKey` discards the peer's. Only a key that is NEVER
 * seeded is absent on a fresh install, and absent is precisely the case where the union takes the
 * remote's value instead. That is why `onboarding_complete` was never at risk and
 * `location_priming_declined` was.
 *
 * Which matters because STRIPPING IS DONE BY THE SENDER. Both filters live in the code that serves a
 * body, so listing a key here buys this device nothing until the PEER ships the same list — until then
 * the peer keeps serving the row and `mergeSettings` has no filter on the incoming side to refuse it.
 * SEEDING the key to a value that reads as "unset" is therefore belt-and-braces: it works immediately,
 * unilaterally, and without waiting on the other platform's release. It is not a substitute for
 * classification (which is what stops this device exporting the row, and what the byte paths key off),
 * but for a never-seeded key admitted on bar 3 it is the half that protects the user today.
 * `location_priming_declined` is seeded to '0' for exactly this reason, and the three RESUME CURSORS
 * (`cal_backfill_through`, `cal_sync_through`, `info_requests_last_pull`) to '' — see below.
 *
 * WHICH SEED VALUE IS SAFE IS A PER-KEY QUESTION, decided at the key's READERS, not by analogy. The
 * bar is that the seeded value must be indistinguishable from ABSENT to every one of them, and it is
 * easy to clear for a flag and easy to fail for a cursor. `location_priming_declined` could take '0'
 * because it is a decline COUNT and `parseDeclineCount` scores '0' and absent identically — which is
 * also why widening it from a '0'/'1' flag needed no migration: the seeded value was already the
 * count it now means. A cursor is parsed too, but the same '0' would not read as
 * "unset" — it would read as a real epoch position, and `cal_backfill_through` would mark its whole
 * ten-year walk complete on the first step, having scanned nothing. What makes '' safe for all three
 * cursors is that each reader spells "no cursor yet" as a FALSY guard (`if (s)`,
 * `s ? Number(s) : fallback`), and '' takes the same branch as a missing row. A key whose readers
 * offered no such value would be one to leave UNSEEDED rather than to force: the classification still
 * stands, and a wrong sentinel is a worse bug than the absence it closes. Proven at the readers in
 * `lib/calendar-sync.cursor-seed.test.ts` and `data/seed.resume-cursors.test.ts`.
 *
 * MIRRORED ON THE DESKTOP at `dunbar-desktop/lib/deviceLocalSettings.js`, which is plain Node and cannot
 * import this TS — the same arrangement as `snapshotDigest`/`readSnapshotJson`. The two lists MUST stay
 * identical, and they fail in two DIFFERENT ways when they don't, depending on the key:
 *   • A CHURNING cursor one side omits and the other keeps sending is a permanent one-sided difference:
 *     `hasSnapshotDelta` never reads empty again, so every pass auto-applies and pushes — the same shape
 *     as the `contact_points` re-mint bug, and just as invisible, because the sync still "works".
 *   • A STATIC flag converges after a single pass instead of treadmilling, but converges onto the WRONG
 *     value. `mergeSettings` has NO filter on the incoming side, and `unionByKey` SEEDS a key the local
 *     side is MISSING, so a peer that still sends the row hands it to a device that never had it. The
 *     body filter is the ONLY thing between a peer's copy and this device's row, which is why it is
 *     worth nothing unless both sides apply it.
 *
 * HOW THAT IS ENFORCED. Both suites pin the SAME sorted vector (`device-local-settings.test.ts` here,
 * `test/deviceLocalSettings.test.js` there) AND each one parses the OTHER repo's list off disk and asserts
 * it equals that vector. The pinned vector ALONE never enforced the cross-repo contract, though it was
 * documented for a long time as if it did: it only ever compares a list against a literal in its own repo,
 * so a key added here — with this repo's vector dutifully updated, exactly as intended — left both suites
 * green while the lists silently diverged. `location_priming_declined` shipped one-sided that way. The
 * sibling read is the half that actually fails on drift; it skips when the other checkout is absent, so it
 * guards a developer's push rather than a bare CI container.
 */

/** Exact-match per-device keys. Keep sorted; the pinned test vector on both ends is sorted. */
export const DEVICE_LOCAL_SETTING_KEYS: readonly string[] = [
  // Count of cold starts on THIS device, gating the first-run hint window. `post-sync-refresh.ts`
  // independently documents it as per-device: adopting a peer's count would replay or suppress first-run
  // hints on the wrong device.
  'app_run_count',
  // Resume cursor for THIS device's calendar backfill walk (oldest point scanned). SEEDED to '' —
  // adopting a peer's value resumes the walk at the Mac's oldest point, so the history between it and
  // this phone's real position is never imported.
  'cal_backfill_through',
  // The birthday-titled events seen on THIS device's calendars (`CAL_BIRTHDAY_EVENTS_KEY` in
  // `lib/google-calendar.ts`), read by the desktop Assistant's birthday miner. Per-device for the same
  // reason as its sibling diagnostic: it describes which of THIS device's calendars were scanned, and
  // a peer's list would claim events this device's account never had. Rewritten by every background
  // sync (its `at` field is a fresh timestamp), so the identical-value guard can never absorb it.
  'cal_birthday_events',
  // Interval cursor for THIS device's Google-calendar sync attempt.
  'cal_google_synced_at',
  // Summary of THIS device's last calendar import, read back by Settings ▸ Connections ▸ "Last sync
  // details" (`CAL_IMPORT_DIAG_KEY` in `lib/google-calendar.ts`). Per-device for the same reason as the
  // cursors — it reports which of THIS device's calendars were scanned and why events were dropped, so
  // showing a peer's numbers as this device's last sync would mislead the one screen that answers "did MY
  // import work?".
  //
  // It is also the key that proves the freshness bar has to be read through the VALUE, not the call site:
  // the diagnostic is a JSON blob whose `at` field is a fresh `new Date().toISOString()` every run, so it
  // never repeats and `setSetting`'s identical-value guard can never absorb it — but nothing at the call
  // site looks like a timestamp, which is how it outlived the sweep that caught every sibling cursor. It
  // is written once per connected account at the END of each `importGoogleCalendar` run, unconditionally,
  // even when the import found nothing.
  'cal_last_import_diag',
  // Resume cursor for THIS device's calendar walk (forward bound). SEEDED to '', same failure as its
  // backfill sibling on the other bound.
  'cal_sync_through',
  // Throttle cursor for THIS device's address-book auto-import.
  'contacts_last_sync',
  // Throttle cursor for THIS device's answered-info-request poll. The one that advances on EVERY
  // foreground, which is what made the digest treadmill perpetual rather than merely occasional.
  // SEEDED to '' — adopting a peer's value lands this device inside the throttle window, so answers
  // that arrived while only the Mac was polling are never pulled.
  'info_requests_last_pull',
  // Which nudge title THIS device last used, so the next one doesn't repeat it.
  'last_nudge_variant',
  // How many times the user has waved off the location soft-ask ON THIS DEVICE
  // (`LOCATION_PRIMING_DECLINED_KEY` in `lib/added-location.ts`). Admitted on bar 3, not bar 2: it is a
  // user-driven count that ticks at most a handful of times and never churns, but it is a PERMISSION
  // decision, and a permission is a property of one device's OS. It also gates a prompt iOS will surface
  // EXACTLY ONCE — the decline path returns before `requestForegroundPermissionsAsync`, so a declining
  // device leaves its system prompt unspent. Adopting a peer's declines therefore silently burns a
  // capability the adopting device still has and its user never waived: pair a NEW iPhone to an existing
  // Mac and the count arrives in the first sync, so that phone never primes despite never having been
  // asked. The Mac cannot even hold a meaningful value of its own — both writers are gated on native
  // (`useAddedLocation` and `useWhereLocationHint` open with the same platform check), so the desktop
  // never writes this key and only ever carries a copy the phone pushed. Also SEEDED to '0' (see the
  // seeding note above), which is what closes that pairing case without waiting on a desktop release.
  'location_priming_declined',
];

/**
 * The same admission bar, for key FAMILIES whose exact key isn't knowable ahead of time because it embeds
 * a runtime id.
 *
 * Kept as an explicit prefix list rather than a loose pattern so it stays as auditable as the exact-match
 * set: a prefix admits only keys that a single module builds by concatenating its own constant with an id
 * it owns.
 */
export const DEVICE_LOCAL_SETTING_PREFIXES: readonly string[] = [
  // `shared_circle_last_pull:<sharedCircleId>` — the per-circle throttle cursor for THIS device's relay
  // poll (`SHARED_CIRCLE_LAST_PULL_PREFIX` in `lib/shared-circles/sync.ts`). Written with a FRESH
  // `Date.now()` every time the 3-minute window opens, so unlike a re-asserted flag the identical-value
  // guard can never absorb it. Per-device by construction — a peer's poll timestamp would wrongly
  // suppress this device's own poll.
  'shared_circle_last_pull:',
];

/** Whether a `settings` row is per-device bookkeeping — see the module doc for the admission bar. */
export function isDeviceLocalSettingKey(key: string): boolean {
  if (DEVICE_LOCAL_SETTING_KEYS.includes(key)) return true;
  return DEVICE_LOCAL_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Drop the per-device rows from a `settings` list on its way into a snapshot body.
 *
 * Applied at the BODY boundary rather than inside `readLocalSnapshot`, deliberately: the local snapshot is
 * also the `local` side of the merge and of `hasSnapshotDelta`, and it must keep describing the database
 * honestly there. Filtering only what LEAVES the device means the row still merges local-wins against
 * itself (so it is never deleted) and the delta scan still compares like with like.
 */
export function withoutDeviceLocalSettings<T extends { key: string }>(rows: readonly T[]): T[] {
  return rows.filter((row) => !isDeviceLocalSettingKey(row.key));
}
