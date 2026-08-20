/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The phone↔desktop lockstep guard.
 *
 * `dunbar-desktop/lib/deviceLocalSettings.js` mirrors this list because the desktop is plain Node and can't
 * import this TS. An ASYMMETRIC exclusion is worse than no exclusion: the side that keeps sending a row the
 * other omits either produces a difference `hasSnapshotDelta` can never resolve (a churning cursor — every
 * pass auto-applies and pushes ~23.9MB forever, the same shape as the `contact_points` re-mint bug, and
 * invisible in normal use because the sync still "works") or, for a static flag, gets SEEDED onto the peer
 * by `unionByKey`, since `mergeSettings` does not filter its incoming side.
 *
 * THE GUARD IS IN TWO PARTS, and the second is the one with teeth:
 *   1. The PINNED VECTOR below, carried identically by both repos. It catches a change to THIS repo's list
 *      that forgets to update THIS repo's vector.
 *   2. THE SIBLING READ, which parses the desktop's list off disk and asserts it equals that same vector.
 *
 * Part 1 was long documented as enforcing the cross-repo contract, and never did — it only compares a list
 * against a literal in its own repo, so adding a key here and updating the vector below (exactly what you
 * are supposed to do) left both suites green while the lists diverged. `location_priming_declined` shipped
 * one-sided that way and no suite noticed. Part 2 is what actually fails on drift.
 *
 * If you are here because part 1 failed: add the key to the desktop mirror and its pinned vector too, then
 * update the vector below. If part 2 failed, the two checkouts genuinely disagree — reconcile them.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LOCATION_PRIMING_DECLINED_KEY } from '@/lib/added-location';

import {
  DEVICE_LOCAL_SETTING_KEYS,
  DEVICE_LOCAL_SETTING_PREFIXES,
  isDeviceLocalSettingKey,
  withoutDeviceLocalSettings,
} from './device-local-settings';

/** MUST equal `DEVICE_LOCAL_SETTING_KEYS` in `dunbar-desktop/lib/deviceLocalSettings.js`, in this order. */
const PINNED_KEYS = [
  'app_run_count',
  'cal_backfill_through',
  'cal_birthday_events',
  'cal_google_synced_at',
  'cal_last_import_diag',
  'cal_sync_through',
  'contacts_last_sync',
  'info_requests_last_pull',
  'last_nudge_variant',
  'location_priming_declined',
];

/** MUST equal `DEVICE_LOCAL_SETTING_PREFIXES` in `dunbar-desktop/lib/deviceLocalSettings.js`. */
const PINNED_PREFIXES = ['shared_circle_last_pull:'];

/** The desktop mirror in a sibling checkout: `<workspace>/dunbar-desktop` next to `<workspace>/dunbar-app`. */
const DESKTOP_MIRROR = join(__dirname, '..', '..', '..', 'dunbar-desktop', 'lib', 'deviceLocalSettings.js');

/**
 * Pull a `const NAME = [ ... ];` list of single-quoted literals out of TS/JS source text.
 *
 * Line comments are stripped BEFORE anything else is located, because both lists are densely annotated and
 * the prose is full of apostrophes ("doesn't", "machine's") that would otherwise read as literal delimiters
 * and manufacture phantom entries. Anchored on `const NAME` so a mention of the name in the module doc
 * can't be mistaken for the declaration.
 */
function readStringArrayLiteral(source: string, name: string): string[] | null {
  const opener = new RegExp(`const\\s+${name}[^=]*=\\s*\\[`).exec(source);
  if (!opener) return null;
  const rest = source.slice(opener.index + opener[0].length).replace(/\/\/[^\n]*/g, '');
  const end = rest.indexOf('];');
  if (end === -1) return null;
  return [...rest.slice(0, end).matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

// Skipped rather than failed when there is no sibling checkout, so a bare CI container doesn't red-flag on
// a repo it was never given. That does mean a developer's push is the enforcement point — which is also
// where the drift is introduced, so it is the right place to catch it.
const itWithDesktop = existsSync(DESKTOP_MIRROR) ? it : it.skip;

describe('device-local settings cross-repo mirror', () => {
  // THE CHECK WITH TEETH. Every other test in this file compares this repo against itself; this is the only
  // assertion that can observe the desktop, and so the only one that can see the lists diverge.
  itWithDesktop('should hold the IDENTICAL list to the desktop mirror in the sibling checkout', () => {
    const source = readFileSync(DESKTOP_MIRROR, 'utf8');
    const keys = readStringArrayLiteral(source, 'DEVICE_LOCAL_SETTING_KEYS');
    const prefixes = readStringArrayLiteral(source, 'DEVICE_LOCAL_SETTING_PREFIXES');

    // A parse miss must FAIL rather than quietly pass: the guard is worthless if a refactor on the desktop
    // side can silently turn it off.
    expect(keys).not.toBeNull();
    expect(prefixes).not.toBeNull();
    expect(keys).toEqual(PINNED_KEYS);
    expect(prefixes).toEqual(PINNED_PREFIXES);
  });
});

describe('device-local settings key list', () => {
  it('should match the pinned vector the desktop mirror pins too', () => {
    const keys = [...DEVICE_LOCAL_SETTING_KEYS];
    const prefixes = [...DEVICE_LOCAL_SETTING_PREFIXES];

    expect(keys).toEqual(PINNED_KEYS);
    expect(prefixes).toEqual(PINNED_PREFIXES);
  });

  it('should keep the list sorted, so the two sides stay diffable by eye', () => {
    const keys = [...DEVICE_LOCAL_SETTING_KEYS];
    const sorted = [...keys].sort();

    expect(keys).toEqual(sorted);
  });

  it('should classify every pinned key, and the prefix family by any suffix', () => {
    const classified = PINNED_KEYS.filter(isDeviceLocalSettingKey);
    const relayCursor = isDeviceLocalSettingKey('shared_circle_last_pull:sc_abc123');

    expect(classified).toEqual(PINNED_KEYS);
    expect(relayCursor).toBe(true);
  });

  it('should NOT classify genuinely shared settings, whose changes must still cross', () => {
    // The controls: a preference, the user's own profile, and the shared-circle mapping triad. If any of
    // these were classified they would stop crossing to the peer entirely — a silent data-loss bug, not
    // merely a lost optimisation.
    const shared = [
      'theme_pref',
      'name_order',
      'my_profile',
      'anon_id',
      'cal_perm',
      'connected_cal_google',
      'contact_snapshot_ids',
      'shared_circle_for:work',
      'shared_circle_for_at:work',
      'shared_circle_for_tomb:work',
    ].filter(isDeviceLocalSettingKey);

    expect(shared).toEqual([]);
  });

  it('should classify the location soft-ask decline under the key the flow actually writes', () => {
    // Pins the literal in the list to the constant `use-added-location` reads/writes, so renaming one
    // without the other cannot silently un-classify a permission decision back into synced user data.
    const classified = isDeviceLocalSettingKey(LOCATION_PRIMING_DECLINED_KEY);

    expect(classified).toBe(true);
    expect(PINNED_KEYS).toContain(LOCATION_PRIMING_DECLINED_KEY);
  });

  it('should keep a declining device from exporting its decline to the peer', () => {
    // The concrete regression: a phone that declined pushes the flag, a NEW phone paired to the same Mac
    // adopts it and silently never primes despite holding an unspent OS prompt.
    const rows = [
      { key: 'theme_pref', value: 'dark' },
      { key: LOCATION_PRIMING_DECLINED_KEY, value: '1' },
    ];

    const filtered = withoutDeviceLocalSettings(rows);

    expect(filtered).toEqual([{ key: 'theme_pref', value: 'dark' }]);
  });

  it('should not classify a key that merely CONTAINS a device-local name', () => {
    // The prefix match is anchored, so a shared key that embeds a cursor name is unaffected.
    const embedded = isDeviceLocalSettingKey('pref_shared_circle_last_pull:x');
    const suffixed = isDeviceLocalSettingKey('app_run_count_pref');

    expect(embedded).toBe(false);
    expect(suffixed).toBe(false);
  });
});

describe('withoutDeviceLocalSettings', () => {
  it('should drop per-device rows and keep every shared one, in order', () => {
    const rows = [
      { key: 'theme_pref', value: 'dark' },
      { key: 'info_requests_last_pull', value: '1770000000000' },
      { key: 'my_profile', value: '{"name":"Ada"}' },
      { key: 'shared_circle_last_pull:sc_1', value: '1770000000001' },
      { key: 'shared_circle_for:work', value: 'sc_1' },
    ];

    const filtered = withoutDeviceLocalSettings(rows);

    expect(filtered).toEqual([
      { key: 'theme_pref', value: 'dark' },
      { key: 'my_profile', value: '{"name":"Ada"}' },
      { key: 'shared_circle_for:work', value: 'sc_1' },
    ]);
  });

  it('should return an equal list when there is nothing per-device to drop', () => {
    const rows = [{ key: 'theme_pref', value: 'dark' }];

    const filtered = withoutDeviceLocalSettings(rows);

    expect(filtered).toEqual(rows);
  });

  it('should not mutate the list it was given (the caller still needs the full local snapshot)', () => {
    const rows = [
      { key: 'app_run_count', value: '427' },
      { key: 'theme_pref', value: 'dark' },
    ];

    withoutDeviceLocalSettings(rows);

    expect(rows).toHaveLength(2);
  });
});
