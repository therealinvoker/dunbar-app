/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { SyncSummary } from './SyncSummary';

// SyncSummary reads theme-aware styles/colors via `use-theme`, which transitively pulls in the
// SQLite-backed db (no native binding under Jest). Stub it to the no-db path. Hoisted above imports.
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

/** Whole-screen rendered text (DFS over the JSON tree), for asserting headline/body copy. */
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
  // Join without a separator — the RN text nodes already carry their own inter-word spacing.
  return parts.join('');
}

const button = (tree: TestRenderer.ReactTestRenderer, labelRe: RegExp): ReactTestInstance =>
  tree.root.find(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      ((typeof n.props.accessibilityLabel === 'string' && labelRe.test(n.props.accessibilityLabel)) ||
        labelRe.test(textOf(n))),
  );

describe('SyncSummary', () => {
  it('should headline the plural count of newly imported people', () => {
    const tree = render(<SyncSummary imported={42} primaryLabel="Done" onPrimary={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/42 new people imported/i);
  });

  it('should use the singular form for exactly one imported person', () => {
    const tree = render(<SyncSummary imported={1} primaryLabel="Done" onPrimary={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/1 new person imported/i);
    expect(text).not.toMatch(/people/i);
  });

  it('should show an "already in sync" state when nothing new was imported', () => {
    const tree = render(<SyncSummary imported={0} primaryLabel="Done" onPrimary={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/up to date|already in sync/i);
    expect(text).not.toMatch(/\bimported\b/i);
  });

  it('should mention existing contacts were merged/enriched without duplicates', () => {
    const tree = render(<SyncSummary imported={3} enriched={5} primaryLabel="Done" onPrimary={jest.fn()} />);

    const text = screenText(tree);

    expect(text).toMatch(/5 existing contacts were merged and enriched/i);
    expect(text).toMatch(/no duplicates/i);
  });

  it('should render the provided primary label and fire onPrimary when pressed', () => {
    const onPrimary = jest.fn();
    const tree = render(
      <SyncSummary imported={7} primaryLabel="Review circle choices" onPrimary={onPrimary} trailingArrow />,
    );

    act(() => button(tree, /review circle choices/i).props.onPress());

    expect(onPrimary).toHaveBeenCalledTimes(1);
  });
});
