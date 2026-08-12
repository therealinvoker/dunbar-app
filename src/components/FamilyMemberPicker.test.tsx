/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { FamilyMemberPicker, OPTIONS_LIST_HEIGHT } from './FamilyMemberPicker';

// use-theme reaches through to the SQLite-backed db, which has no native binding under Jest.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(ui: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(ui);
  });
  return tree;
}

const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];

const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll((n) => n.props.accessibilityLabel === 'Search people or type a name')[0];

const person = (over: Partial<Person>): Person => ({ id: 'x', name: 'X', ...over }) as unknown as Person;

const PEOPLE: Person[] = [
  person({ id: 'p2', name: 'Jamie Doe' }),
  person({ id: 'p3', name: 'Sam Rivers' }),
  person({ id: 'self', name: 'Me Myself' }),
  person({ id: 'hidden1', name: 'Ghost Person', hidden: true }),
];

describe('FamilyMemberPicker', () => {
  it('should link an existing person and pick a relationship (two-step)', () => {
    const onSubmit = jest.fn();

    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={onSubmit} onCancel={jest.fn()} />,
    );
    // Step 1: choose the person to link.
    act(() => {
      byLabel(tree, 'Link Jamie Doe')!.props.onPress();
    });
    // Step 2: choose the relationship label.
    act(() => {
      byLabel(tree, 'Parent')!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({ relatedPersonId: 'p2', name: 'Jamie Doe', relationship: 'Parent' });
  });

  it('should add a free-text name (no relatedPersonId) when the typed name is used and birthday is skipped', () => {
    const onSubmit = jest.fn();

    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={onSubmit} onCancel={jest.fn()} />,
    );
    act(() => {
      searchInput(tree).props.onChangeText('Aunt Val');
    });
    act(() => {
      byLabel(tree, 'Add "Aunt Val" as a new name')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Sibling')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Skip birthday')!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({ name: 'Aunt Val', relationship: 'Sibling', birthday: undefined });
  });

  it('should advance the free-text option from the search field submit (Enter), not only its row tap', () => {
    const onSubmit = jest.fn();

    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={onSubmit} onCancel={jest.fn()} />,
    );
    act(() => {
      searchInput(tree).props.onChangeText('Baby Robin');
    });
    act(() => {
      searchInput(tree).props.onSubmitEditing();
    });
    act(() => {
      byLabel(tree, 'Child')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Skip birthday')!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({ name: 'Baby Robin', relationship: 'Child', birthday: undefined });
  });

  it('should capture an optional birthday during the free-text add flow', () => {
    const onSubmit = jest.fn();

    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={onSubmit} onCancel={jest.fn()} />,
    );
    act(() => {
      searchInput(tree).props.onChangeText('Little Kiddo');
    });
    act(() => {
      byLabel(tree, 'Add "Little Kiddo" as a new name')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Child')!.props.onPress();
    });
    const birthdayField = tree.root.findAll((n) => n.props.accessibilityLabel === 'Birthday (optional)')[0];
    act(() => {
      birthdayField.props.onChangeText('3/14/1990');
    });
    act(() => {
      byLabel(tree, 'Save family member')!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Little Kiddo',
      relationship: 'Child',
      birthday: { month: 3, day: 14, year: 1990 },
    });
  });

  it('should NOT offer the in-flow birthday step when linking an existing person', () => {
    const onSubmit = jest.fn();

    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={onSubmit} onCancel={jest.fn()} />,
    );
    act(() => {
      byLabel(tree, 'Link Jamie Doe')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Parent')!.props.onPress();
    });

    // Linked members submit straight away — no birthday field is shown for them.
    const birthdayField = tree.root.findAll((n) => n.props.accessibilityLabel === 'Birthday (optional)');

    expect(birthdayField).toHaveLength(0);
    expect(onSubmit).toHaveBeenCalledWith({ relatedPersonId: 'p2', name: 'Jamie Doe', relationship: 'Parent' });
  });

  it('should exclude the current person and hidden people from the link list', () => {
    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );

    const self = byLabel(tree, 'Link Me Myself');
    const hidden = byLabel(tree, 'Link Ghost Person');
    const jamie = byLabel(tree, 'Link Jamie Doe');

    expect(self).toBeUndefined();
    expect(hidden).toBeUndefined();
    expect(jamie).toBeDefined();
  });

  it('should wrap the native sheet in a keyboard-aware view so the list stays above the keyboard', () => {
    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );

    const avoider = tree.root.findAll((n) => n.props.behavior === 'padding' || n.props.behavior === 'height');
    const search = searchInput(tree);

    expect(avoider.length).toBeGreaterThan(0);
    expect(search).toBeDefined();
  });

  it('should filter the link list by the typed query', () => {
    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );
    act(() => {
      searchInput(tree).props.onChangeText('sam');
    });

    const sam = byLabel(tree, 'Link Sam Rivers');
    const jamie = byLabel(tree, 'Link Jamie Doe');

    expect(sam).toBeDefined();
    expect(jamie).toBeUndefined();
  });

  it('should keep a fixed-height options list so the picker does not collapse as results filter', () => {
    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );
    // The clip wrapper owns the fixed height (RN Web ScrollView alone grows with content).
    const wraps = tree.root.findAll(
      (n) => n.props.style != null && (n.props.style as { height?: number }).height === OPTIONS_LIST_HEIGHT,
    );

    expect(OPTIONS_LIST_HEIGHT).toBeGreaterThan(0);
    expect(wraps.length).toBeGreaterThan(0);
  });

  it('should still offer the free-text Add row when the query exactly matches an existing contact name', () => {
    const onSubmit = jest.fn();
    const peopleWithNamesake: Person[] = [
      person({ id: 'a1', name: 'Ashley' }),
      person({ id: 'a2', name: 'Ashley Brookes' }),
      ...PEOPLE,
    ];

    const tree = render(
      <FamilyMemberPicker
        visible
        people={peopleWithNamesake}
        excludePersonId="self"
        onSubmit={onSubmit}
        onCancel={jest.fn()}
      />,
    );
    // Typing the EXACT full name of an existing contact ("Ashley") must not suppress the Add row.
    act(() => {
      searchInput(tree).props.onChangeText('Ashley');
    });

    const add = byLabel(tree, 'Add "Ashley" as a new name');
    const link = byLabel(tree, 'Link Ashley');

    expect(add).toBeDefined();
    expect(link).toBeDefined();

    // Tapping it advances the free-text flow and submits a name-only member (no relatedPersonId).
    act(() => {
      add!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Child')!.props.onPress();
    });
    act(() => {
      byLabel(tree, 'Skip birthday')!.props.onPress();
    });

    expect(onSubmit).toHaveBeenCalledWith({ name: 'Ashley', relationship: 'Child', birthday: undefined });
    expect(onSubmit.mock.calls[0][0].relatedPersonId).toBeUndefined();
  });

  it('should put the free-text Add row ABOVE any Link matches so a non-friend name is always first', () => {
    const tree = render(
      <FamilyMemberPicker visible people={PEOPLE} excludePersonId="self" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );
    // "sam" matches Sam Rivers (Link) AND is not an exact name match → free-text Add also appears.
    act(() => {
      searchInput(tree).props.onChangeText('sam');
    });

    const add = byLabel(tree, 'Add "sam" as a new name');
    const link = byLabel(tree, 'Link Sam Rivers');
    // Walk option buttons in document order; Add must precede Link.
    const optionLabels = tree.root
      .findAll((n) => typeof n.props.accessibilityLabel === 'string' && typeof n.props.onPress === 'function')
      .map((n) => n.props.accessibilityLabel as string)
      .filter((label) => label.startsWith('Add "') || label.startsWith('Link '));

    expect(add).toBeDefined();
    expect(link).toBeDefined();
    expect(optionLabels.indexOf('Add "sam" as a new name')).toBeLessThan(optionLabels.indexOf('Link Sam Rivers'));
  });
});

/**
 * The picker is rendered by the person screen unconditionally and spends nearly all of its life CLOSED,
 * while `people` — the whole contact list — is a fresh array on every store bump. Scanning it to fill a
 * list nobody can see was part of the reload cascade a single circle pick pays for (the device log
 * showed two full cascades per pick over an 8,300-person list), so the closed picker must not touch it.
 */
describe('FamilyMemberPicker while closed', () => {
  /** A people list that records how many times a predicate looked at one of its rows. */
  function countingPeople(): { people: Person[]; reads: () => number } {
    let reads = 0;
    const rows = ['p2', 'p3'].map(
      (id) =>
        ({
          id,
          name: `Person ${id}`,
          get hidden() {
            reads += 1;
            return false;
          },
        }) as unknown as Person,
    );
    return { people: rows, reads: () => reads };
  }

  it('should not scan the people list while it is closed', () => {
    // Arrange.
    const { people, reads } = countingPeople();

    // Act: mount closed, then re-render as an unrelated store bump would.
    const tree = render(
      <FamilyMemberPicker
        visible={false}
        people={people}
        excludePersonId="self"
        onSubmit={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    act(() => {
      tree.update(
        <FamilyMemberPicker
          visible={false}
          people={[...people]}
          excludePersonId="self"
          onSubmit={jest.fn()}
          onCancel={jest.fn()}
        />,
      );
    });

    // Assert.
    expect(reads()).toBe(0);
  });

  it('should scan the people list as soon as it opens', () => {
    // Arrange: the control — skipping the scan must not cost the list when it is actually needed.
    const { people, reads } = countingPeople();
    const tree = render(
      <FamilyMemberPicker
        visible={false}
        people={people}
        excludePersonId="self"
        onSubmit={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    // Act.
    act(() => {
      tree.update(
        <FamilyMemberPicker
          visible
          people={people}
          excludePersonId="self"
          onSubmit={jest.fn()}
          onCancel={jest.fn()}
        />,
      );
    });

    // Assert: the rows are resolved and offered for linking.
    expect(reads()).toBeGreaterThan(0);
    expect(byLabel(tree, 'Link Person p2')).toBeDefined();
  });
});
