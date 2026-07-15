/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { YearInteractions } from '@/lib/top-interactions';

import { TopInteractions } from './TopInteractions';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const person = (id: string, name: string) => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
});

const YEARS: YearInteractions[] = [
  {
    year: 2024,
    friends: [
      { person: person('a', 'Alice Adams'), count: 12 },
      { person: person('b', 'Bob Brown'), count: 5 },
    ],
  },
  {
    year: 2023,
    friends: [{ person: person('c', 'Carol Clark'), count: 3 }],
  },
];

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const pressableByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('TopInteractions', () => {
  it('should render a selectable chip for every year with data', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const chips = tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Show top friends for'),
    );

    expect(chips).toHaveLength(2);
  });

  it('should default to the most recent year and show its ranked friends', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const text = treeText(tree);

    expect(text).toContain('Alice Adams');
    expect(text).toContain('Bob Brown');
    expect(text).not.toContain('Carol Clark');
  });

  it('should mark the active year chip as selected', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const active = pressableByLabel(tree, 'Show top friends for 2024');

    expect(active.props.accessibilityState).toEqual({ selected: true });
  });

  it('should swap the friend list when another year is selected', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    act(() => {
      pressableByLabel(tree, 'Show top friends for 2023').props.onPress();
    });
    const text = treeText(tree);

    expect(text).toContain('Carol Clark');
    expect(text).not.toContain('Alice Adams');
  });

  it('should navigate to a friend when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const tree = render(<TopInteractions years={YEARS} onSelectFriend={onSelectFriend} />);

    act(() => {
      pressableByLabel(tree, 'Alice Adams, 12 interactions in 2024').props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should show a graceful empty message when there is no dated interaction data', () => {
    const tree = render(<TopInteractions years={[]} />);

    const text = treeText(tree);

    expect(text).toContain('to see who you spent the most time with');
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});
