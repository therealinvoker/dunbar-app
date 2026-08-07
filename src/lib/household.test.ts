/// <reference types="jest" />
import { HOUSEHOLD_LABELS, isHouseholdLabel } from './household';
import { RELATIONSHIP_OPTIONS, reverseRelationship } from './relationships';

describe('household', () => {
  it('should treat a partner and a child as household members', () => {
    const inHousehold = ['Partner/Spouse', 'Child'].map(isHouseholdLabel);

    expect(inHousehold).toEqual([true, true]);
  });

  it('should NOT treat other relatives as household members', () => {
    const others = ['Parent', 'Sibling', 'Grandparent', 'Grandchild', 'Aunt/Uncle', 'Niece/Nephew', 'Cousin', 'Other'];

    const inHousehold = others.map(isHouseholdLabel);

    expect(inHousehold).toEqual(others.map(() => false));
  });

  it('should ignore blank and unknown labels', () => {
    const results = ['', '   ', 'spouse', 'wife', 'Roommate'].map(isHouseholdLabel);

    expect(results).toEqual([false, false, false, false, false]);
  });

  it('should only name labels the picker can actually offer', () => {
    // The household is written through linkRelationship, which reverses only the ten canonical
    // labels — a household label outside them could never become a real link.
    const offered = HOUSEHOLD_LABELS.map((label) => RELATIONSHIP_OPTIONS.includes(label));
    const reversible = HOUSEHOLD_LABELS.map((label) => reverseRelationship(label) !== 'Other');

    expect(offered).toEqual([true, true]);
    expect(reversible).toEqual([true, true]);
  });
});
