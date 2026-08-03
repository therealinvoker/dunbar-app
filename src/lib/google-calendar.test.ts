/// <reference types="jest" />
import { importGoogleCalendar } from './google-calendar';
import type { CalendarMeeting } from '@/data/repository';

const mockRecordCalendarMeetings = jest.fn();
const mockRecomputeCalendarPeople = jest.fn();
jest.mock('@/data/repository', () => ({
  recordCalendarMeetings: (...a: unknown[]) => mockRecordCalendarMeetings(...a),
  recomputeCalendarPeople: (...a: unknown[]) => mockRecomputeCalendarPeople(...a),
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
  mockFetchWithTimeout.mockReset();
});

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
});
