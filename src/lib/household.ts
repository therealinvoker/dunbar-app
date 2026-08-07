/**
 * THE USER'S HOUSEHOLD — their partner and their children.
 *
 * There is no household record. The household IS the user's own `Partner/Spouse` and `Child`
 * relationship rows on the person they designated as themselves (`user_self_person_id`) — the rows
 * the family picker writes, which SQLite persists and sync carries between devices for free. A
 * separate store would be a second copy of the same fact, free to drift from the card the user
 * actually edits.
 *
 * WHY THE CONCEPT EXISTS AT ALL: the desktop Assistant reads these rows back (see
 * dunbar-desktop/lib/assistantHousehold.js) and refuses to suggest a household member as some OTHER
 * contact's relative unless the message grammatically binds them to the kinship word. A spouse is
 * named in every thread, beside every kinship word in the language, which is exactly the shape that
 * produces a wrong suggestion.
 *
 * Partner and children only. A parent or a sibling is family without sharing the house, and treating
 * them as household members would suppress real suggestions.
 */

import { type RelationshipLabel } from './relationships';

/** The relationship labels that place somebody in the user's household. */
export const HOUSEHOLD_LABELS: readonly RelationshipLabel[] = ['Partner/Spouse', 'Child'];

/** True when a relationship label places its subject in the household. */
export function isHouseholdLabel(label: string): boolean {
  return (HOUSEHOLD_LABELS as readonly string[]).includes(String(label ?? '').trim());
}
