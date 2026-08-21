/// <reference types="jest" />

/**
 * Why the seeded calendar cursors are '' and not '0', proven at the REAL reader.
 *
 * `cal_sync_through` and `cal_backfill_through` are seeded in `SETTINGS_DEFAULTS` so a fresh install
 * HOLDS them, because `unionByKey` fills only the keys the local side is MISSING — see
 * `seed.resume-cursors.test.ts` for that half. Seeding is only safe if the seeded value is
 * indistinguishable from absent to every reader, and for a cursor that is a much sharper condition
 * than it was for a boolean flag: these values are parsed as epoch milliseconds, so a wrong sentinel
 * does not read as "unset", it reads as a real position in time that the scan then trusts.
 *
 * `runCalendarSyncStep` is the only reader of either. It is driven here against a fake calendar so
 * the assertions are about the windows actually scanned and the cursors actually written — the two
 * things a wrong sentinel corrupts.
 */

import type { CalendarMeeting } from '@/data/repository';
import { SETTINGS_DEFAULTS } from '@/data/seed';

import { KEY_BACKFILL_THROUGH, KEY_SYNC_THROUGH, runCalendarSyncStep } from './calendar-sync';

// Declared after the imports but read only inside the factory arrows below, which do not run until a
// test calls them — so the `jest.mock` calls babel hoists above these lines never touch a live TDZ.
const mockSettings = new Map<string, string>();
const mockScanCalendarWindow = jest.fn();
const mockGetCalendarAccess = jest.fn();

// Same reason as `db-merge.test.ts`: `@/data/seed` pulls in the SQLite-backed db at load time, and
// there is no native binding under Jest. Hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/data/repository', () => ({
  getSetting: async (key: string) => mockSettings.get(key),
  setSetting: async (key: string, value: string) => {
    mockSettings.set(key, value);
  },
  recordCalendarMeetings: async (meetings: CalendarMeeting[]) => ({
    newMeetings: meetings.length,
    affectedEmails: [],
  }),
  recomputeCalendarPeople: async () => undefined,
  recomputeAllScores: async () => undefined,
  countCalendarPeople: async () => 0,
}));
jest.mock('@/lib/contacts', () => ({
  getCalendarAccess: () => mockGetCalendarAccess(),
  requestCalendarAccess: () => mockGetCalendarAccess(),
  scanCalendarWindow: (from: number, to: number) => mockScanCalendarWindow(from, to),
}));
jest.mock('@/lib/calendar-google-sync', () => ({
  hasConnectedGoogleAccounts: async () => false,
  syncGoogleCalendars: async () => undefined,
}));
jest.mock('@/lib/meeting-guess-run', () => ({ runMeetingGuessEnrichment: async () => undefined }));
jest.mock('@/lib/circle-resort', () => ({ notifyImportComplete: async () => undefined }));
jest.mock('@/data/init', () => ({ initDatabaseSync: () => undefined }));
jest.mock('expo-task-manager', () => ({
  defineTask: () => undefined,
  isTaskRegisteredAsync: async () => false,
}));
jest.mock('expo-background-task', () => ({
  getStatusAsync: async () => 1,
  registerTaskAsync: async () => undefined,
  unregisterTaskAsync: async () => undefined,
  BackgroundTaskStatus: { Restricted: 0, Available: 1 },
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));

const KEY_BACKFILL_DONE = 'cal_backfill_done';
const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * DAY_MS;
const NOW = 1_770_000_000_000;

type Window = { from: number; to: number };

/** Every window `runCalendarSyncStep` asked the calendar for, in call order. */
function scannedWindows(): Window[] {
  return mockScanCalendarWindow.mock.calls.map(([from, to]) => ({ from, to }));
}

/**
 * One step against a fake calendar, starting from the given `cal_*` rows. Omit a key to model the
 * row being ABSENT; pass '' to model the seeded row.
 */
async function runStepWith(rows: Record<string, string>) {
  mockSettings.clear();
  mockScanCalendarWindow.mockClear();
  for (const [key, value] of Object.entries(rows)) mockSettings.set(key, value);

  const result = await runCalendarSyncStep();
  return {
    result,
    windows: scannedWindows(),
    settings: Object.fromEntries(mockSettings),
  };
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  mockGetCalendarAccess.mockResolvedValue({ granted: true, unavailable: false });
  mockScanCalendarWindow.mockResolvedValue([]);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the seeded '' cursors are indistinguishable from absent", () => {
  it('should scan exactly the same windows as a fresh install with no rows at all', async () => {
    // The claim the seed rests on, stated as directly as it can be: swapping absent for '' changes
    // nothing a step does. Both take the falsy branch of `if (syncThroughStr)` (no forward scan on
    // the very first step, there being no prior run to catch up from) and of
    // `backfillThroughStr ? Number(...) : now` (backfill starts at NOW and walks back one window).
    const absent = await runStepWith({});
    const seeded = await runStepWith({ [KEY_SYNC_THROUGH]: '', [KEY_BACKFILL_THROUGH]: '' });

    expect(seeded.windows).toEqual(absent.windows);
    expect(seeded.windows).toEqual([{ from: NOW - YEAR_MS, to: NOW }]);
    expect(seeded.result).toEqual(absent.result);
  });

  it('should leave the same cursors behind, so step two also matches', async () => {
    // Indistinguishable on the FIRST step would be worth little if the seed left a different
    // resume point: the divergence would just surface a step later.
    const absent = await runStepWith({});
    const seeded = await runStepWith({ [KEY_SYNC_THROUGH]: '', [KEY_BACKFILL_THROUGH]: '' });

    expect(seeded.settings).toEqual(absent.settings);
    expect(seeded.settings[KEY_BACKFILL_THROUGH]).toBe(String(NOW - YEAR_MS));
    expect(seeded.settings[KEY_SYNC_THROUGH]).toBe(String(NOW));
  });

  it('should not mark the backfill done, so all ten years remain to be walked', async () => {
    const seeded = await runStepWith({ [KEY_SYNC_THROUGH]: '', [KEY_BACKFILL_THROUGH]: '' });

    expect(seeded.result.done).toBe(false);
    expect(seeded.settings[KEY_BACKFILL_DONE]).toBeUndefined();
  });
});

describe("why the sentinel is NOT '0'", () => {
  it("should retire the entire backfill on the first step if '0' were seeded", async () => {
    // The reason this key could not take the `location_priming_declined` treatment. '0' is a
    // non-empty string, so `backfillThroughStr ? Number(...) : now` yields 0 rather than NOW: the
    // walk starts at the epoch, `chunkStart` clamps to `floor`, `chunkStart <= floor` fires, and the
    // step writes `cal_backfill_done`. Ten years of history are marked scanned having never been
    // read, and nothing revisits a finished backfill. That is strictly WORSE than the peer-adoption
    // bug the seed exists to prevent, and it would land on every fresh install rather than only on
    // ones paired to a stale Mac.
    const zero = await runStepWith({ [KEY_BACKFILL_THROUGH]: '0' });

    expect(zero.result.done).toBe(true);
    expect(zero.settings[KEY_BACKFILL_DONE]).toBe('1');

    // And the contrast, on the same reader: '' leaves the walk intact.
    const seeded = await runStepWith({ [KEY_BACKFILL_THROUGH]: '' });

    expect(seeded.result.done).toBe(false);
    expect(seeded.settings[KEY_BACKFILL_DONE]).toBeUndefined();
  });

  it("should ask iOS for a 56-year forward window if '0' were seeded", async () => {
    // The forward bound fails differently but just as clearly: `if (syncThroughStr)` passes on the
    // truthy '0', so the step scans from the epoch to now in ONE query — far past the event-query
    // span cap `BACKFILL_WINDOW_MS` is sized to respect.
    const zero = await runStepWith({ [KEY_SYNC_THROUGH]: '0' });

    expect(zero.windows).toContainEqual({ from: 0, to: NOW });

    // '' takes the falsy branch instead, and asks for no forward window at all.
    const seeded = await runStepWith({ [KEY_SYNC_THROUGH]: '' });

    expect(seeded.windows).not.toContainEqual(expect.objectContaining({ from: 0 }));
  });
});

describe('the seeded values are the ones actually shipped', () => {
  it('should seed both calendar cursors under the keys this module reads', () => {
    // Pins the literals in `SETTINGS_DEFAULTS` to the constants the scan resolves, so renaming one
    // without the other cannot silently stop seeding the key that needs it — and pins the sentinel
    // itself, so the '' the tests above prove safe is the '' the seed writes.
    const defaults: Record<string, string> = { ...SETTINGS_DEFAULTS };

    expect(defaults[KEY_SYNC_THROUGH]).toBe('');
    expect(defaults[KEY_BACKFILL_THROUGH]).toBe('');
  });
});
