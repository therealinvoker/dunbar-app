/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CircleList, cadencePhrase, circleMetaLine } from './CircleList';
import type { CircleView } from '@/hooks/use-theme';

// The theme + circle-registry hooks reach through the repository to the
// SQLite-backed db, which has no native binding under Jest. Stub it to the
// no-db path so `useCircles` falls back to the built-in five.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

// Circle rows are the buttons carrying an `accessibilityState.selected` boolean;
// they render in the registry's closest → most-distant order.
const rows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      typeof n.props.accessibilityState?.selected === 'boolean',
  );

const viewFor = (over: Partial<CircleView>): CircleView =>
  ({
    key: 'x',
    label: 'X',
    shortLabel: 'X',
    position: 0,
    cadenceDays: 7,
    isBuiltin: true,
    isTerminal: false,
    color: '#000',
    tint: '#fff',
    ...over,
  }) as CircleView;

describe('CircleList', () => {
  it('should render one row per built-in circle', () => {
    const tree = render(<CircleList selected="network" onSelect={jest.fn()} />);

    const options = rows(tree);

    expect(options).toHaveLength(5);
  });

  it('should mark the selected circle and no other', () => {
    const tree = render(<CircleList selected="inner" onSelect={jest.fn()} />);

    const options = rows(tree);
    const selectedStates = options.map((o) => o.props.accessibilityState.selected);

    expect(selectedStates).toEqual([true, false, false, false, false]);
  });

  it('should call onSelect with the tapped circle key', () => {
    const onSelect = jest.fn();
    const tree = render(<CircleList selected="network" onSelect={onSelect} />);

    act(() => {
      rows(tree)[0]!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('inner');
  });

  it('should render the cadence subtitle for each row', () => {
    const tree = render(<CircleList selected="inner" onSelect={jest.fn()} />);

    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('weekly · up to 5');
  });

  it('should drop any circle whose key is in excludeKeys', () => {
    const circles = [
      viewFor({ key: 'new', label: 'New and Updated' }),
      viewFor({ key: 'inner', label: 'Inner' }),
      viewFor({ key: 'network', label: 'Network', isTerminal: true }),
    ];
    const tree = render(
      <CircleList selected="network" onSelect={jest.fn()} circles={circles} excludeKeys={['new']} />,
    );

    const options = rows(tree);
    const labels = options.map((o) => o.props.accessibilityLabel);

    expect(options).toHaveLength(2);
    expect(labels.some((label: string) => label.includes('New and Updated'))).toBe(false);
  });

  it('should keep every circle when excludeKeys is empty or omitted', () => {
    const circles = [
      viewFor({ key: 'new', label: 'New and Updated' }),
      viewFor({ key: 'inner', label: 'Inner' }),
    ];
    const tree = render(<CircleList selected="inner" onSelect={jest.fn()} circles={circles} />);

    const options = rows(tree);

    expect(options).toHaveLength(2);
  });
});

describe('cadencePhrase', () => {
  it('should describe common rhythms and the terminal group', () => {
    const weekly = cadencePhrase(viewFor({ cadenceDays: 7 }));
    const monthly = cadencePhrase(viewFor({ cadenceDays: 30 }));
    const yearly = cadencePhrase(viewFor({ cadenceDays: 365 }));
    const never = cadencePhrase(viewFor({ cadenceDays: 0 }));
    const unsorted = cadencePhrase(viewFor({ isTerminal: true, cadenceDays: 0 }));

    expect(weekly).toBe('weekly');
    expect(monthly).toBe('monthly');
    expect(yearly).toBe('yearly');
    expect(never).toBe('never');
    expect(unsorted).toBe('unsorted');
  });
});

describe('circleMetaLine', () => {
  it('should append the soft limit when present', () => {
    const withLimit = circleMetaLine(viewFor({ cadenceDays: 14, softLimit: 5 }));
    const withoutLimit = circleMetaLine(viewFor({ cadenceDays: 14 }));

    expect(withLimit).toBe('every 2 weeks · up to 5');
    expect(withoutLimit).toBe('every 2 weeks');
  });
});
