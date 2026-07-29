/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { FamilyMemberPicker } from './FamilyMemberPicker';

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

  it('should add a free-text name (no relatedPersonId) when the typed name is used', () => {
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

    expect(onSubmit).toHaveBeenCalledWith({ relatedPersonId: undefined, name: 'Aunt Val', relationship: 'Sibling' });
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
});
