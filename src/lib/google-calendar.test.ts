/// <reference types="jest" />
import {
  CAL_BIRTHDAY_EVENTS_KEY,
  CAL_IMPORT_DIAG_KEY,
  importGoogleCalendar,
  mergeBirthdayEvents,
  type CalBirthdayEvent,
} from './google-calendar';
import type { CalendarMeeting } from '@/data/repository';

const mockRecordCalendarMeetings = jest.fn();
const mockRecomputeCalendarPeople = jest.fn();
const mockSetSetting = jest.fn();
const mockGetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  recordCalendarMeetings: (...a: unknown[]) => mockRecordCalendarMeetings(...a),
  recomputeCalendarPeople: (...a: unknown[]) => mockRecomputeCalendarPeople(...a),
  setSetting: (...a: unknown[]) => mockSetSetting(...a),
  getSetting: (...a: unknown[]) => mockGetSetting(...a),
}));

const mockFetchWithTimeout = jest.fn();
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...a: unknown[]) => mockFetchWithTimeout(...a),
}));

const CAL_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';

// Two calendars on the account: the primary ("self") plus a shared team calendar.
const CALENDAR_LIST = {
  items: [
    { id: 'me@example.com', primary: true },
    { id: 'team@group.calendar.google.com' },
  ],
};

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

/** All event-list request URLs seen this run, in call order. */
function eventListUrls(): string[] {
  return mockFetchWithTimeout.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes('/events?'));
}

/** Parse the `timeMax` query param (ISO string) out of an events URL → epoch ms. */
function timeMaxOf(url: string): number {
  const match = /[?&]timeMax=([^&]+)/.exec(url);
  if (!match) throw new Error(`no timeMax in ${url}`);
  return Date.parse(decodeURIComponent(match[1]));
}

beforeEach(() => {
  mockRecordCalendarMeetings.mockReset().mockResolvedValue({ newMeetings: 0, affectedEmails: [] });
  mockRecomputeCalendarPeople.mockReset().mockResolvedValue(undefined);
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockGetSetting.mockReset().mockResolvedValue(null);
  mockFetchWithTimeout.mockReset();
});

/** The birthday-event blob this run wrote, or null when it wrote none. */
function birthdayEventsWritten(): CalBirthdayEvent[] | null {
  const call = mockSetSetting.mock.calls.find((c) => c[0] === CAL_BIRTHDAY_EVENTS_KEY);
  return call ? JSON.parse(String(call[1])).events : null;
}

describe('importGoogleCalendar', () => {
  it('should fetch events from EVERY calendar on the account, not just the primary', async () => {
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) return Promise.resolve(jsonResponse(CALENDAR_LIST));
      return Promise.resolve(jsonResponse({ items: [] }));
    });

    await importGoogleCalendar('tok');

    const urls = eventListUrls();
    const primaryQueried = urls.some((u) => u.includes(encodeURIComponent('me@example.com')));
    const teamQueried = urls.some((u) =>
      u.includes(encodeURIComponent('team@group.calendar.google.com')),
    );

    expect(primaryQueried).toBe(true);
    expect(teamQueried).toBe(true);
  });

  it('should query a time window that extends into the FUTURE so upcoming/today events are captured', async () => {
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) return Promise.resolve(jsonResponse(CALENDAR_LIST));
      return Promise.resolve(jsonResponse({ items: [] }));
    });
    const before = Date.now();

    await importGoogleCalendar('tok');

    const [firstEventsUrl] = eventListUrls();
    const timeMax = timeMaxOf(firstEventsUrl);

    expect(timeMax).toBeGreaterThan(before);
  });

  it('should request events ordered by start time so pagination is deterministic', async () => {
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) return Promise.resolve(jsonResponse(CALENDAR_LIST));
      return Promise.resolve(jsonResponse({ items: [] }));
    });

    await importGoogleCalendar('tok');

    const [firstEventsUrl] = eventListUrls();

    expect(firstEventsUrl).toContain('orderBy=startTime');
  });

  it('should follow nextPageToken to the end so the NEWEST events are kept, not dropped at the cap', async () => {
    const oldStart = new Date('2019-01-01T10:00:00Z').toISOString();
    const recentStart = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    let eventsCall = 0;
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(jsonResponse({ items: [{ id: 'me@example.com', primary: true }] }));
      }
      eventsCall += 1;
      // Page 1: an old event plus a nextPageToken. Page 2 (final): the recent event.
      if (eventsCall === 1) {
        return Promise.resolve(
          jsonResponse({
            nextPageToken: 'PAGE2',
            items: [
              {
                start: { dateTime: oldStart },
                summary: 'Old sync',
                location: 'Old Place',
                attendees: [
                  { email: 'me@example.com', self: true },
                  { email: 'old@example.com', displayName: 'Old' },
                ],
              },
            ],
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({
          items: [
            {
              start: { dateTime: recentStart },
              summary: 'Recent coffee',
              location: 'New Place',
              attendees: [
                { email: 'me@example.com', self: true },
                { email: 'recent@example.com', displayName: 'Recent' },
              ],
            },
          ],
        }),
      );
    });

    await importGoogleCalendar('tok');

    const followedNextPage = eventListUrls().some((u) => u.includes('pageToken=PAGE2'));
    const recorded = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];
    const recent = recorded.find((m) => m.email === 'recent@example.com');

    expect(followedNextPage).toBe(true);
    expect(recent).toBeDefined();
  });

  it('should turn a freshly-created FUTURE event into a located meeting for its attendee', async () => {
    const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(jsonResponse({ items: [{ id: 'me@example.com', primary: true }] }));
      }
      return Promise.resolve(
        jsonResponse({
          items: [
            {
              start: { dateTime: inTwoHours },
              summary: 'Coffee with Sam',
              location: 'Revolver, 325 Cambie St',
              attendees: [
                { email: 'me@example.com', self: true },
                { email: 'sam@example.com', displayName: 'Sam' },
              ],
            },
          ],
        }),
      );
    });

    await importGoogleCalendar('tok');

    const recorded = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];
    const sam = recorded.find((m) => m.email === 'sam@example.com');

    expect(sam).toBeDefined();
    expect(sam?.location).toBe('Revolver, 325 Cambie St');
    expect(sam?.title).toBe('Coffee with Sam');
  });

  it('should treat an event whose only other guest is ANOTHER owned email of the user as self-only (no meeting, no phantom person)', async () => {
    const start = new Date('2023-05-01T10:00:00Z').toISOString();
    // The account owns TWO calendars/emails: the primary gmail plus a second
    // owned address. On THIS calendar copy the second address is a normal
    // attendee (`self:false`), so only the owner-set match can recognise it.
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(
          jsonResponse({
            items: [
              { id: 'mrholmes@gmail.com', primary: true, accessRole: 'owner' },
              { id: 'ryanh@loi.vc', accessRole: 'owner' },
            ],
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({
          items: [
            {
              start: { dateTime: start },
              summary: 'Focus block',
              organizer: { email: 'mrholmes@gmail.com', self: true },
              attendees: [
                { email: 'mrholmes@gmail.com', self: true },
                { email: 'ryanh@loi.vc', displayName: 'Ryan', self: false },
              ],
            },
          ],
        }),
      );
    });

    await importGoogleCalendar('tok');

    const recorded = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];
    const phantom = recorded.find((m) => m.email === 'ryanh@loi.vc');

    expect(phantom).toBeUndefined();
    expect(recorded).toHaveLength(0);
  });

  it('should still produce a meeting for a genuine non-owned attendee', async () => {
    const start = new Date('2023-05-02T10:00:00Z').toISOString();
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(
          jsonResponse({
            items: [{ id: 'mrholmes@gmail.com', primary: true, accessRole: 'owner' }],
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({
          items: [
            {
              start: { dateTime: start },
              summary: 'Coffee with a friend',
              organizer: { email: 'mrholmes@gmail.com', self: true },
              attendees: [
                { email: 'mrholmes@gmail.com', self: true },
                { email: 'friend@example.com', displayName: 'Friend', self: false },
              ],
            },
          ],
        }),
      );
    });

    await importGoogleCalendar('tok');

    const recorded = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];
    const friend = recorded.find((m) => m.email === 'friend@example.com');

    expect(friend).toBeDefined();
    expect(recorded).toHaveLength(1);
  });

  it('should persist a compact import summary with the newest lastStart, totals and drop tallies', async () => {
    mockRecordCalendarMeetings.mockResolvedValue({
      newMeetings: 2,
      affectedEmails: ['alice@example.com', 'bob@example.com'],
    });
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(jsonResponse({ items: [{ id: 'me@example.com', primary: true }] }));
      }
      return Promise.resolve(
        jsonResponse({
          items: [
            // Oldest 1:1 → one meeting (Alice).
            {
              start: { dateTime: '2020-01-01T10:00:00Z' },
              summary: 'Kickoff',
              attendees: [
                { email: 'me@example.com', self: true },
                { email: 'alice@example.com', displayName: 'Alice' },
              ],
            },
            // Newest 1:1 → one meeting (Bob). This start is the key Oct-2022-style diagnostic number.
            {
              start: { dateTime: '2022-10-05T15:00:00Z' },
              summary: 'Latest catch-up',
              attendees: [
                { email: 'me@example.com', self: true },
                { email: 'bob@example.com', displayName: 'Bob' },
              ],
            },
            // >8 attendees → dropped as an all-hands (tooMany), not a 1:1 signal.
            {
              start: { dateTime: '2021-01-01T09:00:00Z' },
              attendees: Array.from({ length: 9 }, (_, i) => ({ email: `p${i}@example.com` })),
            },
            // No parseable start → dropped (noStart).
            {
              summary: 'Undated',
              attendees: [{ email: 'nostart@example.com' }],
            },
            // Only the user attends → dropped (noNonSelfAttendee).
            {
              start: { dateTime: '2021-06-01T12:00:00Z' },
              attendees: [{ email: 'me@example.com', self: true }],
            },
          ],
        }),
      );
    });

    await importGoogleCalendar('tok');

    const diagCall = mockSetSetting.mock.calls.find((call) => call[0] === CAL_IMPORT_DIAG_KEY);
    const diag = JSON.parse(diagCall![1] as string);
    const newestLastStart = diag.calendars[0].lastStart;

    expect(diagCall).toBeDefined();
    expect(newestLastStart).toBe('2022-10-05T15:00:00.000Z');
    expect(diag.totals).toEqual({ builtMeetings: 2, newMeetings: 2, affectedPeople: 2 });
    expect(diag.drops).toEqual({ noStart: 1, tooMany: 1, noNonSelfAttendee: 1 });
    expect(diag.mode).toBe('full-backfill');
  });
});

describe('the birthday-event channel', () => {
  /** Reply to the calendar-list call, then serve `items` to every event call. */
  function serveEvents(items: unknown[]) {
    mockFetchWithTimeout.mockImplementation((url: string) => {
      if (url.startsWith(CAL_LIST_URL)) {
        return Promise.resolve(jsonResponse({ items: [{ id: 'me@example.com', primary: true }] }));
      }
      return Promise.resolve(jsonResponse({ items }));
    });
  }

  it('should keep a SOLO all-day birthday the attendee filter drops as a meeting', async () => {
    // The canonical birthday event, and the exact shape that was structurally invisible: no guests, so
    // `noNonSelfAttendee` discards it before anything is stored.
    serveEvents([{ start: { date: '2024-03-02' }, summary: "Sarah's birthday" }]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();
    const diagCall = mockSetSetting.mock.calls.find((call) => call[0] === CAL_IMPORT_DIAG_KEY);
    const diag = JSON.parse(diagCall![1] as string);

    expect(events).toEqual([
      {
        title: "Sarah's birthday",
        occurredAt: Date.UTC(2024, 2, 2),
        allDay: true,
        eventType: null,
        birthdayType: null,
      },
    ]);
    expect(diag.drops.noNonSelfAttendee).toBe(1);
  });

  it('should record no meeting for that solo event, so the graph is untouched', async () => {
    // The whole point of the separate channel: admitting the title must not invent a meeting, move a
    // last-contact date, or create a person.
    serveEvents([{ start: { date: '2024-03-02' }, summary: "Sarah's birthday" }]);

    await importGoogleCalendar('tok');

    const meetings = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];
    const recomputed = mockRecomputeCalendarPeople.mock.calls[0][0] as string[];

    expect(meetings).toEqual([]);
    expect(recomputed).toEqual([]);
  });

  it('should ignore an event whose title carries no birthday language', async () => {
    serveEvents([
      { start: { date: '2024-03-02' }, summary: 'Reborn yoga' },
      { start: { date: '2024-03-03' }, summary: 'Standup' },
    ]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();

    expect(events).toBeNull();
  });

  it('should keep a birthday event that ALSO has guests, without disturbing its meeting', async () => {
    // Both outputs are produced from the same event; neither filter is a reason to skip the other.
    serveEvents([
      {
        start: { dateTime: '2024-03-02T19:00:00Z' },
        summary: "Dinner for Sarah's birthday",
        attendees: [
          { email: 'me@example.com', self: true },
          { email: 'bob@example.com', displayName: 'Bob' },
        ],
      },
    ]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();
    const meetings = mockRecordCalendarMeetings.mock.calls[0][0] as CalendarMeeting[];

    expect(events).toHaveLength(1);
    expect(events![0].allDay).toBe(false);
    expect(meetings.map((m) => m.email)).toEqual(['bob@example.com']);
  });

  it('should keep a birthday event dropped as an all-hands', async () => {
    // A shared team "birthdays" calendar invites everyone; the attendee cap is a meeting rule only.
    serveEvents([
      {
        start: { date: '2024-03-02' },
        summary: "Sarah's birthday",
        attendees: Array.from({ length: 9 }, (_, i) => ({ email: `p${i}@example.com` })),
      },
    ]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();

    expect(events).toHaveLength(1);
  });

  it('should carry through the eventType Google puts on a structured birthday', async () => {
    serveEvents([
      { start: { date: '2024-03-02' }, summary: "Sarah Chen's birthday", eventType: 'birthday' },
    ]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();

    expect(events![0].eventType).toBe('birthday');
  });

  it('should carry through birthdayProperties.type, which says what a structured event really is', async () => {
    // `eventType: 'birthday'` covers every special annual date synced from Google Contacts, so the
    // miner needs the narrower type before it will accept a single instance as a birthday.
    serveEvents([
      {
        start: { date: '2024-03-02' },
        summary: "Sarah and Tom's birthday party",
        eventType: 'birthday',
        birthdayProperties: { type: 'anniversary', contact: 'people/c123' },
      },
    ]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();

    expect(events![0].birthdayType).toBe('anniversary');
  });

  it('should keep events already stored from an earlier window rather than replacing them', async () => {
    // The regression this guards: the sync is INCREMENTAL, so a replace would leave the miner with one
    // year of one calendar and no way to see that a title recurs.
    const stored: CalBirthdayEvent[] = [
      {
        title: "Sarah's birthday",
        occurredAt: Date.UTC(2023, 2, 2),
        allDay: true,
        eventType: null,
        birthdayType: null,
      },
    ];
    mockGetSetting.mockResolvedValue(JSON.stringify({ v: 1, at: 'x', events: stored }));
    serveEvents([{ start: { date: '2024-03-02' }, summary: "Sarah's birthday" }]);

    await importGoogleCalendar('tok');

    const events = birthdayEventsWritten();
    const years = events!.map((e) => new Date(e.occurredAt).getUTCFullYear());

    expect(years).toEqual([2024, 2023]);
  });

  it('should not break the import when the stored blob is unreadable', async () => {
    mockGetSetting.mockResolvedValue('{not json');
    serveEvents([{ start: { date: '2024-03-02' }, summary: "Sarah's birthday" }]);

    const result = await importGoogleCalendar('tok');
    const events = birthdayEventsWritten();

    expect(result.newMeetings).toBe(0);
    expect(events).toHaveLength(1);
  });
});

describe('mergeBirthdayEvents', () => {
  const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
  const event = (title: string, occurredAt: number): CalBirthdayEvent => ({
    title,
    occurredAt,
    allDay: true,
    eventType: null,
    birthdayType: null,
  });

  it('should union both sides and order them newest first', () => {
    const stored = [event('A', at(2023, 1, 1))];
    const incoming = [event('B', at(2025, 1, 1)), event('C', at(2024, 1, 1))];

    const merged = mergeBirthdayEvents(stored, incoming);

    expect(merged.map((e) => e.title)).toEqual(['B', 'C', 'A']);
  });

  it('should not grow when a re-scanned window serves the same event again', () => {
    const stored = [event('A', at(2024, 1, 1))];
    const incoming = [event('a', at(2024, 1, 1))];

    const merged = mergeBirthdayEvents(stored, incoming);

    expect(merged).toHaveLength(1);
  });

  it('should keep the same title on a different day as a separate event', () => {
    // Two years of one birthday IS the recurrence signal — collapsing them would destroy it.
    const stored = [event('A', at(2024, 1, 1))];
    const incoming = [event('A', at(2025, 1, 1))];

    const merged = mergeBirthdayEvents(stored, incoming);

    expect(merged).toHaveLength(2);
  });

  it('should drop the oldest events once the cap is reached', () => {
    const stored = Array.from({ length: 2000 }, (_, i) => event('old', at(2000, 1, 1) + i));

    const merged = mergeBirthdayEvents(stored, [event('new', at(2030, 1, 1))]);

    expect(merged).toHaveLength(2000);
    expect(merged[0].title).toBe('new');
  });

  it('should discard a malformed entry rather than passing it to the miner', () => {
    const junk = [{ title: '', occurredAt: 1 }, { title: 'A', occurredAt: NaN }] as CalBirthdayEvent[];

    const merged = mergeBirthdayEvents(junk, []);

    expect(merged).toEqual([]);
  });
});
