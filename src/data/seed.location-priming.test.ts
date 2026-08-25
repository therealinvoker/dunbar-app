/// <reference types="jest" />

/**
 * Why `location_priming_declined` is SEEDED, given it is already classified device-local.
 *
 * Classification only stops THIS device exporting the row. The stripping filter lives in the SENDER's
 * binary and `mergeSettings` has no filter on the incoming side, so a Mac on a build that predates the
 * filter keeps serving `'1'` and the phone has no defence at the merge. What supplies that defence is
 * local-wins — but local-wins can only prefer a value the device actually HOLDS, and `unionByKey` fills a
 * key the local side is MISSING straight from the remote. Absent is the whole exposure.
 *
 * Seeding the key to '0' removes the absence, so the fix lands from the phone alone with no desktop
 * release. These tests pin both halves: the default itself, and the local-wins protection it buys —
 * including that it costs no sync churn, which is the failure mode this area has a history of.
 */

import type { SettingRow } from '@/data/schema';
import type { DbSnapshot } from '@/lib/db-merge';
import { mergeDatabases } from '@/lib/db-merge';
import {
  ADD_FLOW_DECLINE_CAP,
  LOCATION_PRIMING_DECLINED_KEY,
  nextPrimingAction,
  parseDeclineCount,
} from '@/lib/added-location';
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

describe('SETTINGS_DEFAULTS — the location soft-ask decline', () => {
  it('should seed the decline flag under the key the add-contact flow actually writes', () => {
    // Pins the literal in `SETTINGS_DEFAULTS` to the constant `use-added-location` reads, so renaming
    // one without the other cannot silently stop seeding the key that needs it.
    const defaults: Record<string, string> = { ...SETTINGS_DEFAULTS };

    expect(defaults[LOCATION_PRIMING_DECLINED_KEY]).toBe('0');
  });

  it("should seed a value that reads as NOT declined, so '0' and absent behave identically", () => {
    // Every reader goes through `parseDeclineCount`. Seeding must not itself suppress the soft-ask —
    // that would trade the sync bug for a worse one, silently, on every fresh install. This is also
    // the licence the '0'→count widening rode in on: the seeded flag was already a valid zero count.
    const seeded = parseDeclineCount(byKey(freshInstallSettings())[LOCATION_PRIMING_DECLINED_KEY]);
    const absent = parseDeclineCount(undefined);

    expect(seeded).toBe(0);
    expect(seeded).toBe(absent);
    expect(
      nextPrimingAction({
        permission: { status: 'undetermined', canAskAgain: true },
        declined: seeded >= ADD_FLOW_DECLINE_CAP,
      }),
    ).toBe('prime');
  });
});

describe('the seeded default under a merge with a not-yet-updated peer', () => {
  const staleMac = () => snapshot([{ key: LOCATION_PRIMING_DECLINED_KEY, value: '1' }]);

  it("should keep the fresh phone's '0' when the Mac still serves a stale '1'", () => {
    // The user-facing bug: a NEW iPhone paired to an EXISTING Mac inherited "declined" and never
    // offered location capture, despite holding an unspent iOS prompt.
    const phone = snapshot(freshInstallSettings());

    const merged = byKey(mergeDatabases(phone, staleMac()).merged.settings);

    expect(merged[LOCATION_PRIMING_DECLINED_KEY]).toBe('0');
  });

  it("should adopt the Mac's '1' when the key is NOT seeded — the exposure being closed", () => {
    // The control that gives the test above its meaning: without the seeded row, `unionByKey` fills the
    // missing key from the remote. This is what shipping the classification alone left in place.
    const unseeded = snapshot(
      freshInstallSettings().filter((s) => s.key !== LOCATION_PRIMING_DECLINED_KEY),
    );

    const merged = byKey(mergeDatabases(unseeded, staleMac()).merged.settings);

    expect(merged[LOCATION_PRIMING_DECLINED_KEY]).toBe('1');
  });

  it('should leave a REAL decliner declined — seeding must never un-decline anyone', () => {
    // `seedIfNeeded` is guarded by the `seeded` row so it never runs twice, but the merge is the other
    // way this value could be rewritten. Local-wins protects the '1' exactly as it protects the '0'.
    const decliner = snapshot([
      ...freshInstallSettings().filter((s) => s.key !== LOCATION_PRIMING_DECLINED_KEY),
      { key: LOCATION_PRIMING_DECLINED_KEY, value: '1' },
    ]);
    const cleanMac = snapshot([{ key: LOCATION_PRIMING_DECLINED_KEY, value: '0' }]);

    const merged = byKey(mergeDatabases(decliner, cleanMac).merged.settings);

    expect(merged[LOCATION_PRIMING_DECLINED_KEY]).toBe('1');
  });

  it('should produce NO local delta, so the seed cannot start a push treadmill', () => {
    // The churn question. `hasSnapshotDelta` compares the UNFILTERED local snapshot against the merge
    // (that is deliberate — `readLocalSnapshot` has to describe the database honestly). With the row
    // seeded, local and merged both hold '0', so this key contributes nothing and the pass stays a
    // `noop`. Stable on every subsequent pass too, because nothing rewrites the row.
    const phone = snapshot(freshInstallSettings());

    const merged = mergeDatabases(phone, staleMac()).merged;

    expect(hasSnapshotDelta(phone, merged)).toBe(false);
  });

  it('should be the UNSEEDED case that dirties the delta, converging onto the wrong value', () => {
    // The contrast that shows the seed strictly REDUCES churn rather than adding it: unseeded, the first
    // pass is a real delta (the phone commits the Mac's '1'), and only then goes quiet — the documented
    // "static flag converges after a single pass, onto the WRONG value".
    const unseeded = snapshot(
      freshInstallSettings().filter((s) => s.key !== LOCATION_PRIMING_DECLINED_KEY),
    );

    const merged = mergeDatabases(unseeded, staleMac()).merged;

    expect(hasSnapshotDelta(unseeded, merged)).toBe(true);
  });

  it('should stay a no-op across repeated passes (idempotent, both merge orderings)', () => {
    // Guards against the shape of the `contact_points` re-mint bug: a difference that never resolves, so
    // every idle pass auto-applies and pushes. Re-merging the merge output must change nothing.
    const phone = snapshot(freshInstallSettings());

    const once = mergeDatabases(phone, staleMac()).merged;
    const twice = mergeDatabases(once, staleMac()).merged;

    expect(hasSnapshotDelta(once, twice)).toBe(false);
    expect(byKey(twice.settings)[LOCATION_PRIMING_DECLINED_KEY]).toBe('0');
  });
});
