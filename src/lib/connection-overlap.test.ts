/// <reference types="jest" />
import {
  computeConnectionOverlap,
  type ConnectorMembership,
  EMPTY_OVERLAP,
} from './connection-overlap';

const NONE: ConnectorMembership = { contacts: false, calendar: false, messages: false };
const CONTACTS: ConnectorMembership = { contacts: true, calendar: false, messages: false };
const CALENDAR: ConnectorMembership = { contacts: false, calendar: true, messages: false };
const MESSAGES: ConnectorMembership = { contacts: false, calendar: false, messages: true };
const CONTACTS_CALENDAR: ConnectorMembership = { contacts: true, calendar: true, messages: false };
const CONTACTS_MESSAGES: ConnectorMembership = { contacts: true, calendar: false, messages: true };
const CALENDAR_MESSAGES: ConnectorMembership = { contacts: false, calendar: true, messages: true };
const ALL_THREE: ConnectorMembership = { contacts: true, calendar: true, messages: true };

describe('computeConnectionOverlap', () => {
  it('should return an all-zero breakdown for an empty list', () => {
    const result = computeConnectionOverlap([]);

    expect(result).toEqual(EMPTY_OVERLAP);
  });

  it('should count single-connector people in their only-region and total', () => {
    const result = computeConnectionOverlap([CONTACTS, CALENDAR, MESSAGES]);

    expect(result.onlyContacts).toBe(1);
    expect(result.onlyCalendar).toBe(1);
    expect(result.onlyMessages).toBe(1);
    expect(result.contactsTotal).toBe(1);
    expect(result.calendarTotal).toBe(1);
    expect(result.messagesTotal).toBe(1);
    expect(result.total).toBe(3);
    expect(result.none).toBe(0);
  });

  it('should place pairwise members in the exclusive two-set region only', () => {
    const result = computeConnectionOverlap([
      CONTACTS_CALENDAR,
      CONTACTS_MESSAGES,
      CALENDAR_MESSAGES,
    ]);

    expect(result.contactsCalendar).toBe(1);
    expect(result.contactsMessages).toBe(1);
    expect(result.calendarMessages).toBe(1);
    expect(result.onlyContacts).toBe(0);
    expect(result.onlyCalendar).toBe(0);
    expect(result.onlyMessages).toBe(0);
    expect(result.all).toBe(0);
  });

  it('should add pairwise members to both of their circle totals', () => {
    const result = computeConnectionOverlap([CONTACTS_CALENDAR]);

    expect(result.contactsTotal).toBe(1);
    expect(result.calendarTotal).toBe(1);
    expect(result.messagesTotal).toBe(0);
    expect(result.contactsCalendar).toBe(1);
  });

  it('should count an all-three person once in the center and in every total', () => {
    const result = computeConnectionOverlap([ALL_THREE]);

    expect(result.all).toBe(1);
    expect(result.contactsCalendar).toBe(0);
    expect(result.contactsMessages).toBe(0);
    expect(result.calendarMessages).toBe(0);
    expect(result.contactsTotal).toBe(1);
    expect(result.calendarTotal).toBe(1);
    expect(result.messagesTotal).toBe(1);
    expect(result.total).toBe(1);
  });

  it('should tally people with no signal into none but still count the total', () => {
    const result = computeConnectionOverlap([NONE, NONE, CONTACTS]);

    expect(result.none).toBe(2);
    expect(result.onlyContacts).toBe(1);
    expect(result.contactsTotal).toBe(1);
    expect(result.total).toBe(3);
  });

  it('should partition every person into exactly one exclusive region', () => {
    const people = [
      CONTACTS,
      CALENDAR,
      MESSAGES,
      CONTACTS_CALENDAR,
      CONTACTS_MESSAGES,
      CALENDAR_MESSAGES,
      ALL_THREE,
      NONE,
    ];

    const result = computeConnectionOverlap(people);
    const regionSum =
      result.onlyContacts +
      result.onlyCalendar +
      result.onlyMessages +
      result.contactsCalendar +
      result.contactsMessages +
      result.calendarMessages +
      result.all +
      result.none;

    expect(regionSum).toBe(result.total);
    expect(result.total).toBe(people.length);
  });

  it('should keep each circle total equal to the sum of its regions', () => {
    const result = computeConnectionOverlap([
      CONTACTS,
      CONTACTS_CALENDAR,
      CONTACTS_MESSAGES,
      ALL_THREE,
      CALENDAR,
    ]);

    const contactsFromRegions =
      result.onlyContacts + result.contactsCalendar + result.contactsMessages + result.all;

    expect(result.contactsTotal).toBe(contactsFromRegions);
    expect(result.contactsTotal).toBe(4);
    expect(result.calendarTotal).toBe(result.onlyCalendar + result.contactsCalendar + result.calendarMessages + result.all);
  });

  it('should not mutate the input array', () => {
    const input: ConnectorMembership[] = [CONTACTS, ALL_THREE];

    computeConnectionOverlap(input);

    expect(input).toEqual([CONTACTS, ALL_THREE]);
    expect(input).toHaveLength(2);
  });
});
