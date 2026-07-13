/**
 * Pure model for the Network circle's connector filter row.
 *
 * The user can multi-select connector chips (Contacts / Calendar / Messages) to
 * narrow the Network circle to people who have a signal from EVERY selected
 * connector (intersection), ranked by connection frequency. Frequency is the unified
 * closeness `score` (it already blends messages + calendar meetings + contacts),
 * tie-broken by most-recent contact then name. No selection = the default A-Z
 * view, so this module is only consulted when at least one chip is active.
 *
 * Kept side-effect-free and framework-agnostic so the membership + ranking rules
 * are unit-tested in isolation.
 */
import type { Person } from '@/data/types';

/** A single connector the Network filter can key off. */
export type Connector = 'contacts' | 'calendar' | 'messages';

/** The connectors offered as chips, in display order. */
export const CONNECTORS: readonly { key: Connector; label: string }[] = [
  { key: 'contacts', label: 'Contacts' },
  { key: 'calendar', label: 'Calendar' },
  { key: 'messages', label: 'Messages' },
];

/** The per-person connector flags this module reads (a slice of `Person`). */
export type ConnectorFlags = Pick<Person, 'inContacts' | 'hasMeetings' | 'hasMessages'>;

/** Whether a person has a signal from a single connector. */
export function personHasConnector(person: ConnectorFlags, connector: Connector): boolean {
  switch (connector) {
    case 'contacts':
      return !!person.inContacts;
    case 'calendar':
      return !!person.hasMeetings;
    case 'messages':
      return !!person.hasMessages;
    default:
      return false;
  }
}

/**
 * Intersection membership: with no chips selected everyone matches (the caller
 * should keep the default view in that case); otherwise a person matches only
 * when they have a signal from every selected connector, so selecting more chips
 * can only shrink (or hold) the result set.
 */
export function matchesConnectorFilter(
  person: ConnectorFlags,
  selected: ReadonlySet<Connector>,
): boolean {
  if (selected.size === 0) return true;
  for (const connector of selected) {
    if (!personHasConnector(person, connector)) return false;
  }
  return true;
}

/**
 * Rank by connection frequency: closeness `score` descending (highest first),
 * then most-recent contact (`lastContactAt`) descending, then name ascending as
 * a stable, human-friendly final tie-break. Missing signals sort last.
 */
export function compareByFrequency(a: Person, b: Person): number {
  const scoreA = a.score ?? 0;
  const scoreB = b.score ?? 0;
  if (scoreB !== scoreA) return scoreB - scoreA;

  const lastA = a.lastContactAt ?? 0;
  const lastB = b.lastContactAt ?? 0;
  if (lastB !== lastA) return lastB - lastA;

  return (a.name ?? '').localeCompare(b.name ?? '', undefined, { sensitivity: 'base' });
}

/**
 * The filtered, frequency-ranked Network list for the active chip selection.
 * Returns a NEW array (never mutates the input). With no selection it returns
 * the people unchanged — callers use that as the signal to fall back to the
 * default A-Z path rather than rendering this ranked view.
 */
export function filterAndRankByConnector(
  people: readonly Person[],
  selected: ReadonlySet<Connector>,
): Person[] {
  if (selected.size === 0) return [...people];
  return people.filter((p) => matchesConnectorFilter(p, selected)).sort(compareByFrequency);
}

/** Human-readable list of the selected connectors, in display order (for the empty state). */
export function selectedConnectorLabels(selected: ReadonlySet<Connector>): string[] {
  return CONNECTORS.filter(({ key }) => selected.has(key)).map(({ label }) => label);
}
