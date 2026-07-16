/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { UpcomingBirthdayContact } from '@/lib/birthdays';

import { UpcomingBirthdays } from './UpcomingBirthdays';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const birthday = (over: Partial<UpcomingBirthdayContact> = {}): UpcomingBirthdayContact => ({
  id: 'p1',
  name: 'Jane Doe',
  month: 3,
  day: 5,
  occurrenceMs: 0,
  daysUntil: 5,
  ...over,
});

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

describe('UpcomingBirthdays', () => {
  it('should render a labelled, tappable row for each upcoming birthday', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'a', name: 'Alice Adams', month: 3, day: 5, daysUntil: 5 }),
          birthday({ id: 'b', name: 'Bob Brown', month: 3, day: 20, daysUntil: 20 }),
        ]}
      />,
    );

    const rows = tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('birthday'),
    );

    expect(rows).toHaveLength(2);
  });

  it('should show the date and countdown copy for each contact', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'today', name: 'Tina Today', month: 3, day: 5, daysUntil: 0 }),
          birthday({ id: 'tom', name: 'Tom Tomorrow', month: 3, day: 6, daysUntil: 1 }),
          birthday({ id: 'later', name: 'Lena Later', month: 3, day: 10, daysUntil: 5 }),
        ]}
      />,
    );

    const text = treeText(tree);

    expect(text).toContain('Today');
    expect(text).toContain('Tomorrow');
    expect(text).toContain('in 5 days');
    expect(text).toContain('Mar 5');
  });

  it('should route to a person when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        onSelectFriend={onSelectFriend}
      />,
    );

    act(() => {
      pressableByLabel(tree, "Alice Adams's birthday in 5 days, Mar 5").props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should show a graceful empty state when nobody has an upcoming birthday', () => {
    const tree = render(<UpcomingBirthdays birthdays={[]} />);

    const text = treeText(tree);

    expect(text).toContain('No birthdays in the next month');
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});
