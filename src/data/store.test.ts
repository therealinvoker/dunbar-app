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

import { bumpVersion, getUserDataVersion, getVersion, runWhileApplyingSyncSnapshot } from './store';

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
