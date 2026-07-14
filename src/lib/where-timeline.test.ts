/// <reference types="jest" />
import {
  buildMeetups,
  filterMeetups,
  focusIndexForPlace,
  formatMeetupSliderDate,
  locatedPlaces,
  moreAttendeesLabel,
  mostFrequentLocatedPlace,
  placeLabel,
  UNKNOWN_PLACE_LABEL,
  whereEmptyState,
  type Meetup,
  type MeetupTouchpoint,
} from './where-timeline';

const ana = { id: 'p1', name: 'Ana Reyes', initials: 'AR' };
const ben = { id: 'p2', name: 'Ben Ortiz', initials: 'BO' };
const cara = { id: 'p3', name: 'Cara Diaz', initials: 'CD' };

// Fixed local timestamps on distinct days so day-bucketing is deterministic.
const JAN_2_10AM = new Date(2024, 0, 2, 10, 0, 0).getTime();
const JAN_2_11AM = new Date(2024, 0, 2, 11, 0, 0).getTime();
const JAN_5_9AM = new Date(2024, 0, 5, 9, 0, 0).getTime();

describe('buildMeetups', () => {
  it('should return an empty list for no touchpoints', () => {
    const result = buildMeetups([]);

    expect(result).toEqual([]);
  });

  it('should fold multiple attendees of one event into a single meet-up', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Blue Bottle', person: ana },
      { occurredAt: JAN_2_10AM, location: 'Blue Bottle', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe('Blue Bottle');
    expect(result[0].people.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('should sort people within a meet-up by name', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Park', person: cara },
      { occurredAt: JAN_2_10AM, location: 'Park', person: ana },
      { occurredAt: JAN_2_10AM, location: 'Park', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result[0].people.map((p) => p.name)).toEqual(['Ana Reyes', 'Ben Ortiz', 'Cara Diaz']);
  });

  it('should dedupe a person seen twice at the same place that day', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
      { occurredAt: JAN_2_11AM, location: 'Cafe', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].people).toHaveLength(1);
    expect(result[0].when).toBe(JAN_2_10AM);
  });

  it('should keep same-place meet-ups on different days separate', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_5_9AM, location: 'Cafe', person: ben },
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(2);
  });

  it('should keep same-day meet-ups at different places separate', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
      { occurredAt: JAN_2_11AM, location: 'Office', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(2);
  });

  it('should group location-less rows by day and carry an undefined location', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: null, person: ana },
      { occurredAt: JAN_2_11AM, location: '   ', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].location).toBeUndefined();
    expect(result[0].people.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('should separate a located meet-up from a location-less one on the same day', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
      { occurredAt: JAN_2_11AM, location: undefined, person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(2);
  });

  it('should order meet-ups chronologically regardless of input order', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_5_9AM, location: 'Later', person: ben },
      { occurredAt: JAN_2_10AM, location: 'Earlier', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result.map((m) => m.location)).toEqual(['Earlier', 'Later']);
  });

  it('should pin a meet-up to the earliest occurredAt in its group', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_11AM, location: 'Cafe', person: ben },
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result[0].when).toBe(JAN_2_10AM);
  });

  it('should not mutate the input array', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', person: ana },
    ];
    const snapshot = JSON.parse(JSON.stringify(rows));

    buildMeetups(rows);

    expect(rows).toEqual(snapshot);
    expect(rows).toHaveLength(1);
  });

  it('should still include a location-less meet-up in the timeline', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: undefined, person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].location).toBeUndefined();
  });

  it('should carry the event title onto a meet-up', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', title: 'Coffee chat', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result[0].titles).toEqual(['Coffee chat']);
  });

  it('should collect distinct sorted titles for events at the same day and place', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_11AM, location: 'Cafe', title: 'Lunch', person: ben },
      { occurredAt: JAN_2_10AM, location: 'Cafe', title: 'Coffee chat', person: ana },
      { occurredAt: JAN_2_10AM, location: 'Cafe', title: 'Coffee chat', person: cara },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].titles).toEqual(['Coffee chat', 'Lunch']);
  });

  it('should default to an empty titles list when no title is known', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', title: '  ', person: ana },
      { occurredAt: JAN_2_11AM, location: 'Cafe', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result[0].titles).toEqual([]);
  });

  it('should carry the event description onto a meet-up', () => {
    const rows: MeetupTouchpoint[] = [
      {
        occurredAt: JAN_2_10AM,
        location: 'Cafe',
        title: 'Coffee chat',
        description: 'Catch up on the roadmap',
        person: ana,
      },
    ];

    const result = buildMeetups(rows);

    expect(result[0].descriptions).toEqual(['Catch up on the roadmap']);
  });

  it('should collect distinct sorted descriptions for events at the same day and place', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_11AM, location: 'Cafe', description: 'Lunch plans', person: ben },
      { occurredAt: JAN_2_10AM, location: 'Cafe', description: 'Agenda notes', person: ana },
      { occurredAt: JAN_2_10AM, location: 'Cafe', description: 'Agenda notes', person: cara },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].descriptions).toEqual(['Agenda notes', 'Lunch plans']);
  });

  it('should default to an empty descriptions list when no description is known', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'Cafe', description: '   ', person: ana },
      { occurredAt: JAN_2_11AM, location: 'Cafe', person: ben },
    ];

    const result = buildMeetups(rows);

    expect(result[0].descriptions).toEqual([]);
  });

  it('should keep a meet-up whose location is a placeholder (still scrubbable)', () => {
    const rows: MeetupTouchpoint[] = [
      { occurredAt: JAN_2_10AM, location: 'TBD', title: 'Coffee', person: ana },
    ];

    const result = buildMeetups(rows);

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe('TBD');
  });

  it('should HTML-decode entities in location, title, and description', () => {
    const rows: MeetupTouchpoint[] = [
      {
        occurredAt: JAN_2_10AM,
        location: 'Joe &amp; Sons',
        title: 'Tom&#39;s birthday',
        description: 'Vancouver&#39;s newest restaurant &amp; bar',
        person: ana,
      },
    ];

    const result = buildMeetups(rows);

    expect(result[0].location).toBe('Joe & Sons');
    expect(result[0].titles).toEqual(["Tom's birthday"]);
    expect(result[0].descriptions).toEqual(["Vancouver's newest restaurant & bar"]);
  });

  it('should strip HTML tags from the description while keeping line breaks', () => {
    const rows: MeetupTouchpoint[] = [
      {
        occurredAt: JAN_2_10AM,
        location: 'Cafe',
        title: '<b>Team sync</b>',
        description: '<b>Booked by</b>\nGary Amaral\n<br><b>Agenda</b>\nResolutAI',
        person: ana,
      },
    ];

    const result = buildMeetups(rows);

    expect(result[0].titles).toEqual(['Team sync']);
    expect(result[0].descriptions).toEqual([
      'Booked by\nGary Amaral\n\nAgenda\nResolutAI',
    ]);
  });
});

describe('locatedPlaces', () => {
  it('should return an empty list when there are no meet-ups', () => {
    const result = locatedPlaces([]);

    expect(result).toEqual([]);
  });

  it('should return distinct located places sorted alphabetically', () => {
    const result = locatedPlaces([
      { location: 'Park' },
      { location: 'Blue Bottle' },
      { location: 'Park' },
    ]);

    expect(result).toEqual(['Blue Bottle', 'Park']);
  });

  it('should ignore location-less meet-ups', () => {
    const result = locatedPlaces([{ location: 'Cafe' }, { location: undefined }]);

    expect(result).toEqual(['Cafe']);
  });

  it('should exclude placeholder locations like TBD / N/A / -', () => {
    const result = locatedPlaces([
      { location: 'Cafe' },
      { location: 'TBD' },
      { location: 'N/A' },
      { location: '-' },
    ]);

    expect(result).toEqual(['Cafe']);
  });
});

describe('moreAttendeesLabel', () => {
  it('should return null for zero or one attendee', () => {
    expect(moreAttendeesLabel(0)).toBeNull();
    expect(moreAttendeesLabel(1)).toBeNull();
  });

  it('should count the remaining attendees after the first', () => {
    expect(moreAttendeesLabel(2)).toBe('… and 1 more');
    expect(moreAttendeesLabel(5)).toBe('… and 4 more');
  });
});

describe('mostFrequentLocatedPlace', () => {
  it('should return undefined when there are no located meet-ups', () => {
    const result = mostFrequentLocatedPlace([
      { location: undefined, when: JAN_2_10AM },
      { location: 'TBD', when: JAN_5_9AM },
    ]);

    expect(result).toBeUndefined();
  });

  it('should return the place with the most meet-ups', () => {
    const result = mostFrequentLocatedPlace([
      { location: 'Blue Bottle', when: JAN_2_10AM },
      { location: 'Park', when: JAN_2_11AM },
      { location: 'Blue Bottle', when: JAN_5_9AM },
    ]);

    expect(result).toBe('Blue Bottle');
  });

  it('should count case/whitespace variants as the same place', () => {
    const result = mostFrequentLocatedPlace([
      { location: 'Blue Bottle', when: JAN_2_10AM },
      { location: '  blue   bottle ', when: JAN_2_11AM },
      { location: 'Park', when: JAN_5_9AM },
    ]);

    expect(result).toBe('Blue Bottle');
  });

  it('should break count ties by the most recent meet-up', () => {
    const result = mostFrequentLocatedPlace([
      { location: 'Old Cafe', when: JAN_2_10AM },
      { location: 'New Cafe', when: JAN_5_9AM },
    ]);

    expect(result).toBe('New Cafe');
  });

  it('should skip placeholder locations when counting', () => {
    const result = mostFrequentLocatedPlace([
      { location: 'TBD', when: JAN_2_10AM },
      { location: 'TBD', when: JAN_2_11AM },
      { location: 'Cafe', when: JAN_5_9AM },
    ]);

    expect(result).toBe('Cafe');
  });
});

describe('focusIndexForPlace', () => {
  const meetups: Pick<Meetup, 'location'>[] = [
    { location: 'Blue Bottle' },
    { location: 'Nammos Estiatorio' },
    { location: 'Blue Bottle' },
    { location: undefined },
  ];

  it('should return the most-recent (highest) matching index', () => {
    const index = focusIndexForPlace(meetups, 'Blue Bottle');

    expect(index).toBe(2);
  });

  it('should match regardless of case and surrounding whitespace', () => {
    const index = focusIndexForPlace(meetups, '  nammos   ESTIATORIO ');

    expect(index).toBe(1);
  });

  it('should return -1 for a place no meet-up carries', () => {
    const index = focusIndexForPlace(meetups, 'Somewhere Else');

    expect(index).toBe(-1);
  });

  it('should return -1 for an empty or nullish place', () => {
    const empty = focusIndexForPlace(meetups, '');
    const nullish = focusIndexForPlace(meetups, null);

    expect(empty).toBe(-1);
    expect(nullish).toBe(-1);
  });
});

describe('placeLabel', () => {
  it('should return the real location when set', () => {
    const label = placeLabel({ location: 'Blue Bottle' });

    expect(label).toBe('Blue Bottle');
  });

  it('should return the placeholder for a location-less meet-up', () => {
    const label = placeLabel({ location: undefined });

    expect(label).toBe(UNKNOWN_PLACE_LABEL);
  });
});

describe('formatMeetupSliderDate', () => {
  it('should include month, day, and year', () => {
    const ms = new Date(2026, 6, 10, 12, 0, 0).getTime();
    const formatted = formatMeetupSliderDate(ms);

    expect(formatted).toBe('Jul 10, 2026');
  });

  it('should format early-year dates with a four-digit year', () => {
    const ms = new Date(2026, 1, 8, 9, 0, 0).getTime();
    const formatted = formatMeetupSliderDate(ms);

    expect(formatted).toBe('Feb 8, 2026');
  });
});

describe('filterMeetups', () => {
  const meetups: Meetup[] = [
    {
      when: new Date(2026, 6, 10, 10, 0, 0).getTime(),
      location: 'Blue Bottle',
      titles: ['Coffee'],
      descriptions: [],
      people: [ana, ben],
    },
    {
      when: new Date(2026, 1, 8, 9, 0, 0).getTime(),
      location: undefined,
      titles: [],
      descriptions: [],
      people: [cara],
    },
  ];

  it('should return all meet-ups when the query is empty', () => {
    const result = filterMeetups(meetups, '');

    expect(result).toEqual(meetups);
  });

  it('should match person names case-insensitively', () => {
    const result = filterMeetups(meetups, 'ana');

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe('Blue Bottle');
  });

  it('should match place text case-insensitively', () => {
    const result = filterMeetups(meetups, 'blue');

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe('Blue Bottle');
  });

  it('should match formatted month and year substrings', () => {
    const byMonth = filterMeetups(meetups, 'jul');
    const byYear = filterMeetups(meetups, '2026');
    const byDay = filterMeetups(meetups, 'july 10');

    expect(byMonth).toHaveLength(1);
    expect(byYear).toHaveLength(2);
    expect(byDay).toHaveLength(1);
    expect(byDay[0].when).toBe(meetups[0].when);
  });

  it('should return an empty list when nothing matches', () => {
    const result = filterMeetups(meetups, 'zzzzz');

    expect(result).toEqual([]);
  });
});

describe('whereEmptyState', () => {
  it('should show no empty state when there are meet-ups, even without locations', () => {
    const state = whereEmptyState({ connected: true, meetupCount: 3 });

    expect(state).toBeNull();
  });

  it('should show the connect CTA only when not connected and no meet-ups', () => {
    const state = whereEmptyState({ connected: false, meetupCount: 0 });

    expect(state).toBe('not-connected');
  });

  it('should show the no-meet-ups message when connected but empty', () => {
    const state = whereEmptyState({ connected: true, meetupCount: 0 });

    expect(state).toBe('no-meetups');
  });

  it('should never show the connect CTA once meet-ups exist', () => {
    const state = whereEmptyState({ connected: false, meetupCount: 2 });

    expect(state).toBeNull();
  });
});
