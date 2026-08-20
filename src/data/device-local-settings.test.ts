/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The PINNED VECTOR half of the phone↔desktop lockstep guard.
 *
 * `dunbar-desktop/lib/deviceLocalSettings.js` mirrors this list because the desktop is plain Node and can't
 * import this TS. Both suites pin the SAME sorted vector, so adding a key on one side without the other
 * fails that side's suite — which matters because an ASYMMETRIC exclusion is worse than no exclusion: the
 * side that keeps sending a row the other omits produces a difference `hasSnapshotDelta` can never resolve,
 * so every pass auto-applies and pushes ~23.9MB forever. That is the same failure shape as the `contact_points`
 * re-mint bug, and it is invisible in normal use — the sync still "works", it just never rests.
 *
 * If you are here because this test failed after you added a key: add it to the desktop mirror and its
 * pinned vector too, then update the vector below.
 */

import { LOCATION_PRIMING_DECLINED_KEY } from '@/lib/added-location';

import {
  DEVICE_LOCAL_SETTING_KEYS,
  DEVICE_LOCAL_SETTING_PREFIXES,
  isDeviceLocalSettingKey,
  withoutDeviceLocalSettings,
} from './device-local-settings';

/**
 * MUST equal `DEVICE_LOCAL_SETTING_KEYS` in `dunbar-desktop/lib/deviceLocalSettings.js`, in this order —
 * with ONE known exception, `location_priming_declined`, which is listed here and not yet there. See the
 * ⚠️ note in the module doc for why that asymmetry converges instead of treadmilling, and what it still
 * costs until the mirror lands.
 */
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
