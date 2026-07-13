/**
 * A person's membership across the three connection signals Dunbar tracks:
 * Contacts (in the device address book), Calendar (a meeting touchpoint), and
 * Messages (an imported message history). Each flag is independent — a person
 * can carry any combination, including none.
 */
export type ConnectorMembership = {
  contacts: boolean;
  calendar: boolean;
  messages: boolean;
};

/**
 * A 3-set breakdown of people by connector membership. The seven `only*` /
 * pairwise / `all` fields are the EXCLUSIVE Venn regions — every person is
 * counted in exactly one of them (or in `none`), so they partition the whole
 * set. The `*Total` fields are each connector's full circle count (the union of
 * every region that circle touches), which is what the legend shows.
 */
export type ConnectionOverlap = {
  /** In Contacts only. */
  onlyContacts: number;
  /** In Calendar only. */
  onlyCalendar: number;
  /** In Messages only. */
  onlyMessages: number;
  /** Contacts ∩ Calendar, but not Messages. */
  contactsCalendar: number;
  /** Contacts ∩ Messages, but not Calendar. */
  contactsMessages: number;
  /** Calendar ∩ Messages, but not Contacts. */
  calendarMessages: number;
  /** In all three. */
  all: number;
  /** Everyone in Contacts (the full circle). */
  contactsTotal: number;
  /** Everyone in Calendar (the full circle). */
  calendarTotal: number;
  /** Everyone in Messages (the full circle). */
  messagesTotal: number;
  /** People with no connector signal at all. */
  none: number;
  /** Total people considered. */
  total: number;
};

/** A zeroed breakdown, for empty / no-database states. */
export const EMPTY_OVERLAP: ConnectionOverlap = {
  onlyContacts: 0,
  onlyCalendar: 0,
  onlyMessages: 0,
  contactsCalendar: 0,
  contactsMessages: 0,
  calendarMessages: 0,
  all: 0,
  contactsTotal: 0,
  calendarTotal: 0,
  messagesTotal: 0,
  none: 0,
  total: 0,
};

/**
 * Tally a list of people into the 3-set connector breakdown. Pure: never
 * mutates its input. Each person lands in exactly one exclusive region (or
 * `none`) while also incrementing the full-circle total for every connector it
 * carries.
 */
export function computeConnectionOverlap(
  people: readonly ConnectorMembership[],
): ConnectionOverlap {
  const o: ConnectionOverlap = { ...EMPTY_OVERLAP };

  for (const { contacts, calendar, messages } of people) {
    o.total++;
    if (contacts) o.contactsTotal++;
    if (calendar) o.calendarTotal++;
    if (messages) o.messagesTotal++;

    if (contacts && calendar && messages) o.all++;
    else if (contacts && calendar) o.contactsCalendar++;
    else if (contacts && messages) o.contactsMessages++;
    else if (calendar && messages) o.calendarMessages++;
    else if (contacts) o.onlyContacts++;
    else if (calendar) o.onlyCalendar++;
    else if (messages) o.onlyMessages++;
    else o.none++;
  }

  return o;
}
