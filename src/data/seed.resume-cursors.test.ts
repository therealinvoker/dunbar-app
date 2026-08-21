/// <reference types="jest" />

/**
 * Why the three RESUME CURSORS are seeded, given they are already classified device-local.
 *
 * Same argument as `seed.location-priming.test.ts`, applied to a sharper failure. Classification
 * only stops THIS device exporting the row; the stripping filter lives in the SENDER's binary and
 * `mergeSettings` has no filter on the incoming side, so a Mac on a build that predates its own
 * device-local list keeps serving the row. Local-wins is the defence, but it can only prefer a value
 * the device actually HOLDS — `unionByKey` fills a key the local side is MISSING straight from the
 * remote. Absent is the whole exposure, and seeding is what removes it, from the phone alone.
 *
 * What makes these three worse than the location flag is that each is a POSITION IN A SCAN. Adopting
 * a peer's value doesn't mislead a screen, it makes the device conclude it already covered a range it
 * never covered:
 *   - `cal_backfill_through` — the phone resumes its history walk at the Mac's oldest scanned point,
 *     so every calendar-derived touchpoint between the phone's real position and that point is never
 *     imported.
 *   - `cal_sync_through` — the same on the forward bound.
 *   - `info_requests_last_pull` — the poll fast-forwards past its throttle window, so answered info
 *     requests this device has never seen are not pulled.
 * Nothing revisits a passed cursor, so each is a silent, permanent gap.
 *
 * THE SENTINEL IS '' AND NOT '0'. All three readers express "no cursor yet" as a falsy guard, so ''
 * takes the identical branch to an absent row while '0' is a truthy string that parses as a real
 * epoch position. The behavioural half of that proof is at the readers themselves —
 * `calendar-sync.cursor-seed.test.ts` drives `runCalendarSyncStep` (including what '0' would do), and
 * `shouldPullInfoRequests` is exercised directly below. This file pins the merge half: the defaults,
 * the local-wins protection they buy, and that they cost no sync churn.
 */

import { isDeviceLocalSettingKey } from '@/data/device-local-settings';
import type { SettingRow } from '@/data/schema';
import type { DbSnapshot } from '@/lib/db-merge';
import { mergeDatabases } from '@/lib/db-merge';
import { INFO_REQUESTS_LAST_PULL_KEY, shouldPullInfoRequests } from '@/lib/info-request-sync';
import { hasSnapshotDelta } from '@/lib/paired-sync';

import { SETTINGS_DEFAULTS } from './seed';

// Same reason as `db-merge.test.ts`: the merge engine reuses repository primitives that import the
// SQLite-backed db at load time (no native binding under Jest). Hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function snapshot(settings: SettingRow[]): DbSnapshot {
  return { people: [], suppressed: [], touchpoints: [], circles: [], settings };
}

/** The settings rows a fresh install holds, as `seedIfNeeded` writes them. */
function freshInstallSettings(): SettingRow[] {
  return Object.entries(SETTINGS_DEFAULTS).map(([key, value]) => ({ key, value }));
}

const byKey = (rows: SettingRow[]): Record<string, string> =>
  Object.fromEntries(rows.map((s) => [s.key, s.value]));

/**
 * The three keys, each paired with a value a real peer could plausibly be serving — a position far
 * enough from a fresh phone's that adopting it would skip something.
 *
 * The calendar keys are spelled out rather than imported from `@/lib/calendar-sync`, which registers
 * a background task at module load; the pin that stops a rename un-seeding them lives in
 * `calendar-sync.cursor-seed.test.ts`, which imports the constants for exactly that purpose. The
 * `expect(isDeviceLocalSettingKey(...))` below is what keeps these literals honest here: a renamed
 * key would fall out of the device-local list and fail before any merge assertion runs.
 */
const CURSORS: readonly [key: string, stalePeerValue: string][] = [
  ['cal_backfill_through', '1500000000000'],
  ['cal_sync_through', '1769000000000'],
  [INFO_REQUESTS_LAST_PULL_KEY, '1770000000000'],
];

describe.each(CURSORS)('the seeded resume cursor %s', (key, stalePeerValue) => {
  const stalePeer = () => snapshot([{ key, value: stalePeerValue }]);
  const withoutTheCursor = () => freshInstallSettings().filter((s) => s.key !== key);

  it('should be seeded to the empty sentinel under a key that is classified device-local', () => {
    // Both halves of the arrangement in one assertion. The default is what makes the row PRESENT;
    // the classification is what stops this device exporting it. Neither alone is the fix, and the
    // classification check doubles as the guard on the literals in `CURSORS`.
    const defaults: Record<string, string> = { ...SETTINGS_DEFAULTS };

    expect(defaults[key]).toBe('');
    expect(isDeviceLocalSettingKey(key)).toBe(true);
  });

  it("should keep the fresh phone's own position when the Mac serves a stale cursor", () => {
    // The user-facing bug: a NEW iPhone paired to an EXISTING Mac inherits a scan position it never
    // reached, and silently skips everything before it.
    const phone = snapshot(freshInstallSettings());

    const merged = byKey(mergeDatabases(phone, stalePeer()).merged.settings);

    expect(merged[key]).toBe('');
  });

  it("should adopt the Mac's cursor when the key is NOT seeded — the exposure being closed", () => {
    // The control that gives the test above its meaning: without the seeded row, `unionByKey` fills
    // the missing key from the remote. This is what shipping the classification alone left in place.
    const unseeded = snapshot(withoutTheCursor());

    const merged = byKey(mergeDatabases(unseeded, stalePeer()).merged.settings);

    expect(merged[key]).toBe(stalePeerValue);
  });

  it('should leave a device that has really scanned alone — seeding must never rewind a cursor', () => {
    // `seedIfNeeded` is guarded by the `seeded` row so it never runs twice, but the merge is the
    // other way this value could be rewritten. Local-wins protects a real position exactly as it
    // protects the sentinel — including against a peer whose cursor is FURTHER ALONG, which is the
    // direction that would cause a skip.
    const scanned = snapshot([...withoutTheCursor(), { key, value: '1600000000000' }]);
    const aheadPeer = snapshot([{ key, value: '1769999999999' }]);

    const merged = byKey(mergeDatabases(scanned, aheadPeer).merged.settings);

    expect(merged[key]).toBe('1600000000000');
  });

  it('should produce NO local delta, so the seed cannot start a push treadmill', () => {
    // The churn question, and the one this area has a history of getting wrong. `hasSnapshotDelta`
    // compares the UNFILTERED local snapshot against the merge (deliberate — `readLocalSnapshot` has
    // to describe the database honestly). With the row seeded, local and merged both hold '', so the
    // key contributes nothing and the pass stays a `noop`.
    const phone = snapshot(freshInstallSettings());

    const merged = mergeDatabases(phone, stalePeer()).merged;

    expect(hasSnapshotDelta(phone, merged)).toBe(false);
  });

  it('should be the UNSEEDED case that dirties the delta, converging onto the wrong value', () => {
    // The contrast that shows the seed strictly REDUCES churn rather than adding it: unseeded, the
    // first pass is a real delta (the phone commits the Mac's cursor), and only then goes quiet.
    const unseeded = snapshot(withoutTheCursor());

    const merged = mergeDatabases(unseeded, stalePeer()).merged;

    expect(hasSnapshotDelta(unseeded, merged)).toBe(true);
  });

  it('should stay a no-op across repeated passes (idempotent)', () => {
    // Guards against the shape of the `contact_points` re-mint bug: a difference that never resolves,
    // so every idle pass auto-applies and pushes. Re-merging the merge output must change nothing.
    const phone = snapshot(freshInstallSettings());

    const once = mergeDatabases(phone, stalePeer()).merged;
    const twice = mergeDatabases(once, stalePeer()).merged;

    expect(hasSnapshotDelta(once, twice)).toBe(false);
    expect(byKey(twice.settings)[key]).toBe('');
  });
});

describe('all three cursors together, which is how a real pairing meets them', () => {
  const staleMac = () => snapshot(CURSORS.map(([key, value]) => ({ key, value })));

  it('should hold every seeded position against a Mac serving all three', () => {
    const phone = snapshot(freshInstallSettings());

    const merged = mergeDatabases(phone, staleMac()).merged;

    for (const [key] of CURSORS) expect(byKey(merged.settings)[key]).toBe('');
    expect(hasSnapshotDelta(phone, merged)).toBe(false);
  });
});

describe("the info-request poll reads '' exactly as it reads absent", () => {
  // `pullInfoRequestAnswers` parses the row as `lastStr ? Number(lastStr) : undefined` and hands the
  // result here. The seeded '' is falsy, so it arrives as `undefined` — the "never pulled" case that
  // lets the very first foreground poll through. A cursor that suppressed that first poll would hide
  // answers rather than merely delay them.
  const NOW = 1_770_000_000_000;
  const parse = (row: string | undefined) => (row ? Number(row) : undefined);

  it('should allow the first poll for both the seeded row and an absent one', () => {
    expect(shouldPullInfoRequests(parse(''), NOW)).toBe(true);
    expect(shouldPullInfoRequests(parse(undefined), NOW)).toBe(true);
  });

  it("should still throttle once a REAL cursor is written, so '' is not a stuck-open gate", () => {
    // The seed must not disable the throttle it sits in front of — the cursor's actual job, and the
    // reason `info_requests_last_pull` is classified device-local in the first place.
    expect(shouldPullInfoRequests(parse(String(NOW - 1000)), NOW)).toBe(false);
  });

  it("should NOT adopt a stale peer's cursor, which would skip the window it covers", () => {
    // What the seed prevents, expressed at the reader: the Mac's cursor is recent, so a phone that
    // adopted it would sit inside the throttle window and not poll — never pulling the answers that
    // arrived while only the Mac was watching.
    const adoptedFromPeer = parse('1770000000000');

    expect(shouldPullInfoRequests(adoptedFromPeer, NOW)).toBe(false);
  });
});
