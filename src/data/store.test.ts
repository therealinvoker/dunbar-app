/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * Unit coverage for the reactive store's TWO counters and the sync-apply suppression guard.
 *
 * `getVersion()` drives UI re-renders and advances on ANY write (incl. bookkeeping); `getUserDataVersion()`
 * is the "did the user change something a sync must carry?" signal and advances ONLY on non-bookkeeping
 * writes made OUTSIDE a `runWhileApplyingSyncSnapshot` scope. The paired call-home digest probe depends on
 * that distinction (see `paired-callhome.ts`); the end-to-end regression lives in
 * `src/lib/paired-callhome.digest-probe.test.ts`.
 *
 * The store wires its native change listener at import when `expoDb` is truthy, so both facts are
 * established inside the mock factories (a top-level const would still be in its TDZ at that point).
 */

import {
  __resetRunawayBumpDetector,
  __setRunawayBumpReporter,
  bumpVersion,
  getUserDataVersion,
  getVersion,
  INITIAL_USER_DATA_VERSION,
  isDeviceLocalSettingKey,
  runBatched,
  runCoalescedAsync,
  runWhileApplyingSyncSnapshot,
  runWhileWritingDeviceLocalSetting,
  subscribe,
  takeRunawayWriterStack,
} from './store';

// `jest.mock` is hoisted above the import by babel-jest, so the real store still loads through these
// mocks. Holders live inside the factories so they exist the moment the store reads `expoDb` and
// registers its change listener at import (a top-level const would still be in its TDZ then).
jest.mock('@/data/native-sqlite', () => {
  const holder: { fire: ((event: { tableName: string }) => void) | null } = { fire: null };
  return {
    __holder: holder,
    openDatabaseSync: () => ({}),
    addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
      holder.fire = listener;
      return {
        remove: () => {
          holder.fire = null;
        },
      };
    },
  };
});
jest.mock('@/data/db', () => ({ expoDb: {}, db: null, hasDatabase: true }));

const changeHolder = (jest.requireMock('@/data/native-sqlite') as {
  __holder: { fire: ((event: { tableName: string }) => void) | null };
}).__holder;

/** Fire a native change event for `tableName` through the store's registered listener. */
function emitChange(tableName: string): void {
  changeHolder.fire?.({ tableName });
}

beforeEach(() => {
  // The store schedules a 140ms coalescing `emitSoon` on every change; fake timers keep it from leaking.
  jest.useFakeTimers();
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe('store — user-data change counter', () => {
  it('should advance getUserDataVersion on a non-bookkeeping table write', () => {
    const before = getUserDataVersion();

    emitChange('people');

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should NOT advance getUserDataVersion on a bookkeeping table write', () => {
    const before = getUserDataVersion();

    emitChange('paired_desktop');
    emitChange('import_events');

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should NOT advance getUserDataVersion for writes made while applying a sync snapshot', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => {
      emitChange('people');
      emitChange('touchpoints');
      emitChange('circles');
    });

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should resume counting genuine user edits after the sync-apply scope closes', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => {
      emitChange('people');
    });
    emitChange('people'); // a real user edit, outside the scope

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should keep suppressing until the OUTERMOST nested sync-apply scope closes', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => {
      runWhileApplyingSyncSnapshot(() => {
        emitChange('people');
      });
      emitChange('people'); // still inside the outer scope → still suppressed
    });

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should restore counting even if the sync-apply callback throws', () => {
    const before = getUserDataVersion();

    expect(() =>
      runWhileApplyingSyncSnapshot(() => {
        throw new Error('apply failed mid-transaction');
      }),
    ).toThrow('apply failed mid-transaction');
    emitChange('people');

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should return the callback result from runWhileApplyingSyncSnapshot', () => {
    const result = runWhileApplyingSyncSnapshot(() => 42);

    expect(result).toBe(42);
  });
});

/**
 * `settings` is a SYNCED table, so by default a write to it is a user edit the gate must see. A handful of
 * keys in it are per-device bookkeeping though (a launch count, throttle cursors), and those advance on
 * their own schedule — `app_run_count` on every cold start, from `initDatabaseSync()` — which used to
 * withhold the digest from the first pass after every launch. The exclusion has to be declared by the
 * WRITE because the native change event carries only a table name, never the key.
 */
describe('store — per-device settings keys', () => {
  it('should NOT advance getUserDataVersion for a write inside a device-local setting scope', () => {
    const before = getUserDataVersion();

    runWhileWritingDeviceLocalSetting(() => {
      emitChange('settings');
    });

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should still advance getUserDataVersion for an ordinary settings write', () => {
    // The control: exempting a few keys must not exempt the table. Themes, name order, the user's profile
    // and the shared-circle triad all live in `settings` and are genuinely shared.
    const before = getUserDataVersion();

    emitChange('settings');

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should resume counting after the scope closes', () => {
    const before = getUserDataVersion();

    runWhileWritingDeviceLocalSetting(() => {
      emitChange('settings');
    });
    emitChange('settings');

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should restore counting even if the device-local write throws', () => {
    const before = getUserDataVersion();

    expect(() =>
      runWhileWritingDeviceLocalSetting(() => {
        throw new Error('write failed');
      }),
    ).toThrow('write failed');
    emitChange('settings');

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should classify app_run_count as device-local and a shared key as not', () => {
    const launchCounter = isDeviceLocalSettingKey('app_run_count');
    const themePreference = isDeviceLocalSettingKey('theme_pref');

    expect(launchCounter).toBe(true);
    expect(themePreference).toBe(false);
  });

  it('should classify every per-device cursor on the allowlist, and nothing beyond it', () => {
    // Pinned deliberately: the set is small and explicit BY DESIGN, because wrongly excluding a shared key
    // would silently keep real changes out of the gate. Anything added here needs the same justification —
    // per-device by construction AND advancing without a user action (see `data/device-local-settings.ts`).
    // This pins the list as the STORE re-exports it, the path `setSetting` reaches it by; the phone↔desktop
    // lockstep vector lives in `data/device-local-settings.test.ts` and its desktop mirror.
    const deviceLocal = [
      'app_run_count',
      'contacts_last_sync',
      'info_requests_last_pull',
      'cal_google_synced_at',
      'cal_sync_through',
      'cal_backfill_through',
      'cal_last_import_diag',
      'cal_birthday_events',
      'last_nudge_variant',
    ].filter(isDeviceLocalSettingKey);
    // Near-misses that must stay counted: one-shot flags a user action drives, and the contacts snapshot
    // (per-device, but it only writes when membership moved, and that same change imports `people` rows).
    const stillCounted = [
      'cal_perm',
      'cal_backfill_done',
      'connected_cal_google',
      'contact_snapshot_ids',
      'onboarding_complete',
      'user_display_name',
      'name_order',
    ].filter(isDeviceLocalSettingKey);

    expect(deviceLocal).toHaveLength(9);
    expect(stillCounted).toEqual([]);
  });

  it('should classify the calendar import diagnostic, whose freshness is nested inside a JSON blob', () => {
    // The last key to dirty the gate, and the one that shows why the freshness bar has to be judged on the
    // VALUE rather than the call site. Every sibling cursor writes `String(Date.now())`, so a grep for a
    // timestamp found them all; this one writes `JSON.stringify(diag)` where only the blob's inner `at`
    // field is fresh, so it read as an ordinary payload write and survived that sweep. It is written once
    // per connected account at the end of every `importGoogleCalendar` run — unconditionally, even when the
    // import found nothing — which on a two-account device moved the counter by 2 on EVERY foreground.
    const diagnostic = isDeviceLocalSettingKey('cal_last_import_diag');
    // Its own sibling from the same job was already admitted; the pair has to be classified together or the
    // run keeps one un-suppressed writer and the gate can never hold.
    const intervalCursor = isDeviceLocalSettingKey('cal_google_synced_at');

    expect(diagnostic).toBe(true);
    expect(intervalCursor).toBe(true);
  });

  it('should not advance the counter for a device-local settings write, however fresh its value', () => {
    // The behavioural half of the classification above: a value that never repeats still must not move the
    // gate. Written the way the calendar import writes it — a distinct blob each pass — so the test would
    // fail if the fix had relied on `setSetting`'s identical-value guard, which cannot help here.
    const before = getUserDataVersion();

    for (const at of ['2026-08-06T02:11:56.798Z', '2026-08-06T02:22:44.077Z']) {
      runWhileWritingDeviceLocalSetting(() => {
        void JSON.stringify({ at, mode: 'incremental' });
        emitChange('settings');
      });
    }

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should classify the shared-circle poll cursor family by prefix', () => {
    // `shared_circle_last_pull:<sharedCircleId>` embeds a runtime id, so it can't be pinned by exact match.
    // It is written with a FRESH `Date.now()` whenever its 3-minute throttle window opens — the one shape
    // the identical-value guard in `setSetting` can never absorb — which made it a per-foreground gate
    // dirtier from inside the maintenance block that races the call-home.
    const pollCursors = [
      'shared_circle_last_pull:JwHEBsfRn1q7wx02PGUfCbKG',
      'shared_circle_last_pull:STyZlRoMnLv1CVrBup8cH9K5',
    ].filter(isDeviceLocalSettingKey);
    // Sibling shared-circle keys are NOT admitted: they name the pooled circle itself (its relay id, its
    // tombstone, its join stamp), which the peer legitimately reads, and each is written once by a user
    // action rather than by a timer.
    const stillCounted = [
      'shared_circle_for:circle_1785263029695_0dgbp',
      'shared_circle_for_at:circle_1785263029695_0dgbp',
      'shared_circle_for_tomb:circle_1785877259756_fk2ts',
      'shared_circle_deleted:STyZlRoMnLv1CVrBup8cH9K5',
      'shared_circle_relay_registered:JwHEBsfRn1q7wx02PGUfCbKG',
      'shared_circle_identity',
    ].filter(isDeviceLocalSettingKey);

    expect(pollCursors).toHaveLength(2);
    expect(stillCounted).toEqual([]);
  });
});

// The paired call-home pairs a re-hydrated digest against "the counter at launch". It used to SNAPSHOT
// `getUserDataVersion()` at its own import time, which silently made that baseline depend on whether the
// module was evaluated before or after startup's housekeeping writes — and the failure mode is invisible
// (sync quietly gets expensive, or a local repair is never pushed). The baseline is a constant instead.
describe('store — launch baseline for the digest gate', () => {
  it('should be the value the counter starts at, before anything is written', () => {
    const atLaunch = INITIAL_USER_DATA_VERSION;

    expect(atLaunch).toBe(0);
  });

  it('should stay put once writes have advanced the counter past it', () => {
    emitChange('people');
    emitChange('touchpoints');

    const atLaunch = INITIAL_USER_DATA_VERSION;
    const live = getUserDataVersion();

    expect(atLaunch).toBe(0);
    expect(live).toBeGreaterThan(atLaunch);
  });
});

// A write → bumpVersion → re-render → write FEEDBACK LOOP silently pegs the renderer at ~100% CPU in a
// production bundle (React strips its dev warnings). The store carries a pure, non-behavioral detector
// that watches the bump RATE and, well above any legitimate burst, emits ONE throttled report with the
// offending call stack so such a loop names itself in the launch logs. These pin its contract:
//   - a runaway bump storm is reported (with a stack), so the culprit is nameable on the next relaunch;
//   - a normal (even bursty) rate is NEVER reported, so healthy use stays silent;
//   - repeated storms are throttled, so the loop can't drown the logs.
// The "buggy version" this guards against is the loop itself: without the detector a runaway bump storm
// produces NO signal at all (the failing state); with it, the storm is reported (the passing state).
describe('store — runaway version-bump detector', () => {
  beforeEach(() => {
    __resetRunawayBumpDetector();
  });

  afterEach(() => {
    // Restore the production reporter (console.warn) so no test's spy leaks into another.
    __setRunawayBumpReporter((bumpsInWindow, stack) => {
      // eslint-disable-next-line no-console
      console.warn(`[store] Runaway version bumps: ${bumpsInWindow}\n${stack}`);
    });
  });

  it('should report a runaway bump storm exactly once, with a call stack', () => {
    const report = jest.fn();
    __setRunawayBumpReporter(report);

    // Simulate the loop: many synchronous bumps within a single ~1s window (fake timers pin Date.now).
    for (let i = 0; i < 60; i += 1) bumpVersion();

    expect(report).toHaveBeenCalledTimes(1);
    const [bumpsInWindow, stack] = report.mock.calls[0];
    expect(bumpsInWindow).toBeGreaterThan(30);
    expect(typeof stack).toBe('string');
    expect((stack as string).length).toBeGreaterThan(0);
  });

  it('should stay silent for a normal bump rate (a handful of bumps in a window)', () => {
    const report = jest.fn();
    __setRunawayBumpReporter(report);

    for (let i = 0; i < 10; i += 1) bumpVersion();

    expect(report).not.toHaveBeenCalled();
  });

  it('should stay silent when bumps are spread across separate ~1s windows', () => {
    const report = jest.fn();
    __setRunawayBumpReporter(report);

    // 20 bumps, then let the rolling window roll over, then 20 more: neither window crosses the threshold.
    for (let i = 0; i < 20; i += 1) bumpVersion();
    jest.advanceTimersByTime(1001);
    for (let i = 0; i < 20; i += 1) bumpVersion();

    expect(report).not.toHaveBeenCalled();
  });

  it('should throttle repeated storms, then report again once the throttle window elapses', () => {
    const report = jest.fn();
    __setRunawayBumpReporter(report);

    for (let i = 0; i < 60; i += 1) bumpVersion(); // first storm → 1 report
    jest.advanceTimersByTime(1001); // roll the rate window, but stay inside the 5s warn throttle
    for (let i = 0; i < 60; i += 1) bumpVersion(); // still throttled → no new report
    expect(report).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5001); // clear the warn throttle
    for (let i = 0; i < 60; i += 1) bumpVersion(); // storm reported again
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('should capture the writer stack when bumps arrive in tight succession, and clear it on take', () => {
    // Two synchronous bumps (fake timers pin Date.now, so the inter-bump gap is 0 ≤ one frame) look
    // exactly like a write→bump→reload loop and stash the writer's stack for the loop-breaker to report.
    bumpVersion();
    bumpVersion();

    const stack = takeRunawayWriterStack();
    expect(typeof stack).toBe('string');
    expect((stack as string).length).toBeGreaterThan(0);
    // Consuming clears it, so a later, unrelated report can't be mis-attributed to this burst.
    expect(takeRunawayWriterStack()).toBeNull();
  });

  it('should NOT capture a writer stack for a single isolated bump', () => {
    bumpVersion();
    expect(takeRunawayWriterStack()).toBeNull();
  });

  it('should drop a captured writer stack once its ~1s window has rolled over (staleness guard)', () => {
    bumpVersion();
    bumpVersion(); // tight succession → captured
    jest.advanceTimersByTime(1001); // window rolls over
    bumpVersion(); // first bump of the new window clears the stale stack
    expect(takeRunawayWriterStack()).toBeNull();
  });
});

// The cold-start maintenance cascade in `app/_layout.tsx` runs many people-writing
// jobs back-to-back, each of which bumps the version — and each bump used to fire
// its OWN full `computePeople` recompute (~600ms) on the JS thread right as the
// first taps land. `runCoalescedAsync` wraps the whole async cascade and HOLDS
// every recompute (explicit bumps AND iOS's tick-late native change events) for the
// span, flushing EXACTLY ONE at the end. A subscriber invocation IS a recompute, so
// these pin: N writes across a cascade → 1 recompute; the terminal one always fires
// (incl. when a job throws partway, so the final state is never left stale); and it
// nests correctly with the synchronous `runBatched`.
describe('store — runCoalescedAsync (cold-start cascade coalescing)', () => {
  it('should collapse N async writes across the cascade into a SINGLE recompute', async () => {
    const seen = jest.fn();
    const unsub = subscribe(seen);
    const before = getVersion();

    // Model the cascade: each "job" writes people and bumps, with an await between
    // (which is exactly what closes a synchronous `runBatched` — hence the async
    // variant). A native per-row change event (delivered a tick late on iOS) is
    // simulated with `emitChange` and must be held too.
    await runCoalescedAsync(async () => {
      for (let i = 0; i < 5; i += 1) {
        bumpVersion();
        emitChange('people');
        await Promise.resolve();
      }
    });

    unsub();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(getVersion()).toBe(before + 1);
  });

  it('should still flush the terminal recompute when a job throws partway (final state stays visible)', async () => {
    const seen = jest.fn();
    const unsub = subscribe(seen);
    const before = getVersion();

    await expect(
      runCoalescedAsync(async () => {
        bumpVersion();
        emitChange('people');
        await Promise.resolve();
        bumpVersion(); // a second write lands…
        throw new Error('cascade interrupted'); // …then a job fails partway
      }),
    ).rejects.toThrow('cascade interrupted');

    unsub();
    // The `finally` fired the one held recompute before re-raising, so the list
    // reflects the last write rather than being left stale.
    expect(seen).toHaveBeenCalledTimes(1);
    expect(getVersion()).toBe(before + 1);
  });

  it('should flush NOTHING when the cascade wrote nothing (no spurious recompute)', async () => {
    const seen = jest.fn();
    const unsub = subscribe(seen);
    const before = getVersion();

    await runCoalescedAsync(async () => {
      await Promise.resolve();
    });

    unsub();
    expect(seen).not.toHaveBeenCalled();
    expect(getVersion()).toBe(before);
  });

  it('should nest with a synchronous runBatched so inner writes join the one terminal flush', async () => {
    const seen = jest.fn();
    const unsub = subscribe(seen);
    const before = getVersion();

    await runCoalescedAsync(async () => {
      runBatched(() => {
        bumpVersion();
        bumpVersion();
      });
      await Promise.resolve();
      bumpVersion();
    });

    unsub();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(getVersion()).toBe(before + 1);
  });

  it('should return the callback result', async () => {
    const result = await runCoalescedAsync(async () => 'done');

    expect(result).toBe('done');
  });
});

describe('store — UI version', () => {
  it('should advance getVersion on an explicit bumpVersion (bookkeeping refresh)', () => {
    const before = getVersion();

    bumpVersion();

    const after = getVersion();
    expect(after).toBe(before + 1);
  });

  it('should NOT advance getUserDataVersion on an explicit bumpVersion', () => {
    const before = getUserDataVersion();

    bumpVersion();

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });
});
