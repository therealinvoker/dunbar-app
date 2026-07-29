/**
 * Gender-neutral family relationship labels and their deterministic reverses.
 *
 * SEMANTICS: a relationship row on person A's card describes the RELATED person's relationship TO A.
 * e.g. on Ryan's card, adding Jamie as "Parent" means "Jamie is Ryan's parent" — so the reverse row
 * on Jamie's card is "Ryan is Jamie's Child". {@link reverseRelationship} maps each label to the one
 * the linked person's card should show.
 *
 * Kept as a pure, dependency-free module so both the UI (dropdown options) and the repository
 * (writing the paired reverse row) share one source of truth, and so the mapping is unit-testable in
 * isolation.
 */

/** The exact set of relationship labels the family dropdown offers. */
export type RelationshipLabel =
  | 'Partner/Spouse'
  | 'Parent'
  | 'Child'
  | 'Sibling'
  | 'Grandparent'
  | 'Grandchild'
  | 'Aunt/Uncle'
  | 'Niece/Nephew'
  | 'Cousin'
  | 'Other';

/** Options for the relationship dropdown, in display order. */
export const RELATIONSHIP_OPTIONS: readonly RelationshipLabel[] = [
  'Partner/Spouse',
  'Parent',
  'Child',
  'Sibling',
  'Grandparent',
  'Grandchild',
  'Aunt/Uncle',
  'Niece/Nephew',
  'Cousin',
  'Other',
];

/**
 * The reverse of each label — what the OTHER person's card shows. Symmetric labels
 * (Partner/Spouse, Sibling, Cousin, Other) map to themselves; the hierarchical ones flip.
 */
const REVERSE: Record<RelationshipLabel, RelationshipLabel> = {
  'Partner/Spouse': 'Partner/Spouse',
  Parent: 'Child',
  Child: 'Parent',
  Sibling: 'Sibling',
  Grandparent: 'Grandchild',
  Grandchild: 'Grandparent',
  'Aunt/Uncle': 'Niece/Nephew',
  'Niece/Nephew': 'Aunt/Uncle',
  Cousin: 'Cousin',
  Other: 'Other',
};

/** Type guard: is `value` one of the canonical relationship labels? */
export function isRelationshipLabel(value: string): value is RelationshipLabel {
  return (RELATIONSHIP_OPTIONS as readonly string[]).includes(value);
}

/**
 * The reverse relationship label for a linked pair. A recognized canonical label maps through
 * {@link REVERSE}; anything unrecognized (e.g. a legacy free-text relationship that somehow reaches
 * here) falls back to the symmetric 'Other' so a reverse row can still be written safely rather than
 * crashing or inventing an asymmetric guess.
 */
export function reverseRelationship(label: string): RelationshipLabel {
  return isRelationshipLabel(label) ? REVERSE[label] : 'Other';
}
