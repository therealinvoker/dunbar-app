/// <reference types="jest" />
import {
  buildMeetups,
  placeLabel,
  UNKNOWN_PLACE_LABEL,
  whereEmptyState,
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
