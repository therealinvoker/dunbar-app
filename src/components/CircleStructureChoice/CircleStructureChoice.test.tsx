/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleRow } from '@/data/schema';
import { CircleStructureChoice } from './CircleStructureChoice';

// The component reads theme-aware styles via `use-theme`, which transitively pulls in the SQLite-backed
// db (no native binding under Jest). Stub it to the no-db path. Hoisted above imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** Concatenate every string descendant of a node — its rendered text content. */
function textOf(node: ReactTestInstance): string {
  const parts: string[] = [];
  const walk = (children: unknown) => {
    if (typeof children === 'string' || typeof children === 'number') parts.push(String(children));
    else if (Array.isArray(children)) children.forEach(walk);
    else if (children && typeof children === 'object' && 'props' in (children as ReactTestInstance)) {
      walk((children as ReactTestInstance).props?.children);
    }
  };
  walk(node.props.children);
  return parts.join(' ');
}

/** Whole-screen rendered text (DFS over the JSON tree), for asserting headline/body/label copy. */
function screenText(tree: TestRenderer.ReactTestRenderer): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string' || typeof node === 'number') parts.push(String(node));
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object' && 'children' in (node as { children?: unknown })) {
      walk((node as { children?: unknown }).children);
    }
  };
  walk(tree.toJSON());
  return parts.join('');
}

const button = (tree: TestRenderer.ReactTestRenderer, labelRe: RegExp): ReactTestInstance =>
  tree.root.find(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      ((typeof n.props.accessibilityLabel === 'string' && labelRe.test(n.props.accessibilityLabel)) ||
        labelRe.test(textOf(n))),
  );

function circle(over: Partial<CircleRow> & { key: string; label: string }): CircleRow {
  return {
    shortLabel: over.label,
    position: 0,
    color: null,
    tint: null,
    cadenceDays: 0,
    softLimit: null,
    isBuiltin: 0,
    isTerminal: 0,
    createdAt: 0,
    updatedAt: null,
    deletedAt: null,
    ...over,
  };
}

const phoneCircles: CircleRow[] = [
  circle({ key: 'inner', label: 'Inner', position: 0 }),
  circle({ key: 'close', label: 'Close', position: 1 }),
  circle({ key: 'book-club', label: 'Book Club', position: 2 }),
];
const otherCircles: CircleRow[] = [
  circle({ key: 'inner', label: 'Inner', position: 0 }),
  circle({ key: 'network', label: 'Network', position: 1 }),
];

const baseProps = {
  localCircles: phoneCircles,
  remoteCircles: otherCircles,
  affected: 4,
  onChoose: jest.fn(),
  onDecidePerPerson: jest.fn(),
};

describe('CircleStructureChoice', () => {
  it("should show both devices' circle sets with their counts", () => {
    const tree = render(<CircleStructureChoice {...baseProps} onChoose={jest.fn()} onDecidePerPerson={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/This phone · 3/);
    expect(text).toMatch(/Your other device · 2/);
    expect(text).toMatch(/Book Club/);
    expect(text).toMatch(/Network/);
  });

  it('should report how many people the choice affects', () => {
    const tree = render(<CircleStructureChoice {...baseProps} affected={4} onChoose={jest.fn()} onDecidePerPerson={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/4 people are in different circles/i);
  });

  it('should reinforce that the union is non-destructive (every circle kept)', () => {
    const tree = render(<CircleStructureChoice {...baseProps} onChoose={jest.fn()} onDecidePerPerson={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/nothing is deleted/i);
  });

  it("should apply this phone's grouping when the first option is pressed", () => {
    const onChoose = jest.fn();
    const tree = render(<CircleStructureChoice {...baseProps} onChoose={onChoose} onDecidePerPerson={jest.fn()} />);

    act(() => button(tree, /keep this phone.s grouping/i).props.onPress());

    expect(onChoose).toHaveBeenCalledWith('local');
  });

  it("should apply the other device's grouping when the second option is pressed", () => {
    const onChoose = jest.fn();
    const tree = render(<CircleStructureChoice {...baseProps} onChoose={onChoose} onDecidePerPerson={jest.fn()} />);

    act(() => button(tree, /keep your other device.s grouping/i).props.onPress());

    expect(onChoose).toHaveBeenCalledWith('remote');
  });

  it('should fall through to the per-person resolver when "Decide per person" is pressed', () => {
    const onDecidePerPerson = jest.fn();
    const tree = render(
      <CircleStructureChoice {...baseProps} onChoose={jest.fn()} onDecidePerPerson={onDecidePerPerson} />,
    );

    act(() => button(tree, /decide per person/i).props.onPress());

    expect(onDecidePerPerson).toHaveBeenCalledTimes(1);
  });

  it('should expose each device column to assistive tech with its circle count', () => {
    const tree = render(<CircleStructureChoice {...baseProps} onChoose={jest.fn()} onDecidePerPerson={jest.fn()} />);

    const labelled = tree.root.findAll(
      (n) => typeof n.props.accessibilityLabel === 'string' && /circles/i.test(n.props.accessibilityLabel),
    );
    const labels = labelled.map((n) => n.props.accessibilityLabel as string);

    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/This phone: 3 circles/i),
        expect.stringMatching(/Your other device: 2 circles/i),
      ]),
    );
  });
});
