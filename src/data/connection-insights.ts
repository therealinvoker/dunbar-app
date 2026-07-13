import { eq } from 'drizzle-orm';

import { db } from '@/data/db';
import * as schema from '@/data/schema';
import {
  computeConnectionOverlap,
  type ConnectionOverlap,
  type ConnectorMembership,
  EMPTY_OVERLAP,
} from '@/lib/connection-overlap';

/**
 * The connection-type breakdown for the Insights Venn: every non-hidden person
 * tallied by which connectors they carry (Contacts / Calendar / Messages) plus
 * how those memberships overlap.
 *
 * Contacts and Messages come straight off the people rows (`in_contacts` /
 * `message_count`); Calendar membership is "has ≥1 calendar-sourced touchpoint",
 * resolved from a single grouped scan of `touchpoints` rather than a per-person
 * query — so the whole breakdown is two queries regardless of list size.
 */
export async function getConnectionOverlap(): Promise<ConnectionOverlap> {
  if (!db) return EMPTY_OVERLAP;

  const memberRows = db
    .select({
      id: schema.people.id,
      inContacts: schema.people.inContacts,
      messageCount: schema.people.messageCount,
    })
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .all();

  const calendarRows = db
    .select({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.source, 'calendar'))
    .all();
  const calendarIds = new Set(calendarRows.map((row) => row.personId));

  const memberships: ConnectorMembership[] = memberRows.map((row) => ({
    contacts: row.inContacts > 0,
    calendar: calendarIds.has(row.id),
    messages: row.messageCount > 0,
  }));

  return computeConnectionOverlap(memberships);
}
