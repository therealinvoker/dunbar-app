/// <reference types="jest" />

import {
  isRelationshipLabel,
  RELATIONSHIP_OPTIONS,
  reverseRelationship,
  type RelationshipLabel,
} from './relationships';

describe('RELATIONSHIP_OPTIONS', () => {
  it('should offer exactly the ten gender-neutral labels, in display order', () => {
    const options = [...RELATIONSHIP_OPTIONS];

    expect(options).toEqual([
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
    ]);
  });
});

describe('reverseRelationship', () => {
  it('should map symmetric labels to themselves', () => {
    const partner = reverseRelationship('Partner/Spouse');
    const sibling = reverseRelationship('Sibling');
    const cousin = reverseRelationship('Cousin');
    const other = reverseRelationship('Other');

    expect(partner).toBe('Partner/Spouse');
    expect(sibling).toBe('Sibling');
    expect(cousin).toBe('Cousin');
    expect(other).toBe('Other');
  });

  it('should flip the hierarchical labels to their counterpart', () => {
    const parent = reverseRelationship('Parent');
    const child = reverseRelationship('Child');
    const grandparent = reverseRelationship('Grandparent');
    const grandchild = reverseRelationship('Grandchild');
    const auntUncle = reverseRelationship('Aunt/Uncle');
    const nieceNephew = reverseRelationship('Niece/Nephew');

    expect(parent).toBe('Child');
    expect(child).toBe('Parent');
    expect(grandparent).toBe('Grandchild');
    expect(grandchild).toBe('Grandparent');
    expect(auntUncle).toBe('Niece/Nephew');
    expect(nieceNephew).toBe('Aunt/Uncle');
  });

  it('should be an involution — reversing twice returns the original label', () => {
    for (const label of RELATIONSHIP_OPTIONS) {
      const roundTrip = reverseRelationship(reverseRelationship(label));

      expect(roundTrip).toBe(label);
    }
  });

  it('should fall back to the symmetric Other for an unrecognized label', () => {
    const legacy = reverseRelationship('wife');

    expect(legacy).toBe('Other');
  });
});

describe('isRelationshipLabel', () => {
  it('should accept a canonical label and reject a free-text one', () => {
    const canonical = isRelationshipLabel('Parent');
    const freeText = isRelationshipLabel('mother');

    expect(canonical).toBe(true);
    expect(freeText).toBe(false);
  });

  it('should narrow the type so a checked string is usable as a RelationshipLabel', () => {
    const value = 'Sibling';

    if (isRelationshipLabel(value)) {
      const narrowed: RelationshipLabel = value;
      expect(narrowed).toBe('Sibling');
    } else {
      throw new Error('expected Sibling to be a relationship label');
    }
  });
});
