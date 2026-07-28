/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleConflict } from '@/lib/db-merge';
import { CircleConflictResolver } from './CircleConflictResolver';

// The resolver reads theme-aware styles + the circle registry via `use-theme`, which transitively
// pulls in the SQLite-backed db; stub it to the no-db path so the test needs no native binding.
// Hoisted above the imports by babel. The circle registry then falls back to its built-in labels
// (Close / Network), which is all this component renders.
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
    if (typeof children === 'string') parts.push(children);
    else if (Array.isArray(children)) children.forEach(walk);
    else if (children && typeof children === 'object' && 'props' in (children as ReactTestInstance)) {
      walk((children as ReactTestInstance).props?.children);
    }
  };
  walk(node.props.children);
  return parts.join(' ');
}

/** Find a button by its accessibilityLabel OR its rendered text (the shared Button sets neither). */
const button = (tree: TestRenderer.ReactTestRenderer, labelRe: RegExp): ReactTestInstance =>
  tree.root.find(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      ((typeof n.props.accessibilityLabel === 'string' && labelRe.test(n.props.accessibilityLabel)) ||
        labelRe.test(textOf(n))),
  );

function conflict(over: Partial<CircleConflict> = {}): CircleConflict {
  return {
    key: 'email:a@x.com',
    name: 'Sam Rivera',
    localCircle: 'close',
    remoteCircle: 'network',
    locked: null,
    suggested: null,
    ...over,
  };
}

describe('CircleConflictResolver', () => {
  it('should list each conflicting person by name', () => {
    const tree = render(<CircleConflictResolver conflicts={[conflict()]} onResolve={jest.fn()} />);

    const named = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Sam Rivera',
    );

    expect(named.length).toBeGreaterThan(0);
  });

  it('should not resolve until every conflict has a choice', () => {
    const onResolve = jest.fn();
    const tree = render(<CircleConflictResolver conflicts={[conflict()]} onResolve={onResolve} />);

    act(() => button(tree, /keep these choices/i).props.onPress());

    expect(onResolve).not.toHaveBeenCalled();
  });

  it('should resolve with the picked side once chosen', () => {
    const onResolve = jest.fn();
    const tree = render(<CircleConflictResolver conflicts={[conflict()]} onResolve={onResolve} />);

    act(() => button(tree, /other device:/i).props.onPress());
    act(() => button(tree, /keep these choices/i).props.onPress());

    expect(onResolve).toHaveBeenCalledWith({ 'email:a@x.com': 'remote' });
  });

  it('should hand off the resolution only ONCE even if the button is tapped twice', () => {
    // Submit now advances optimistically and applies the union asynchronously, so a fast second tap
    // before this screen unmounts must not resolve twice.
    const onResolve = jest.fn();
    const tree = render(<CircleConflictResolver conflicts={[conflict()]} onResolve={onResolve} />);

    act(() => button(tree, /other device:/i).props.onPress());
    act(() => {
      const keep = button(tree, /keep these choices/i);
      keep.props.onPress();
      keep.props.onPress();
    });

    expect(onResolve).toHaveBeenCalledTimes(1);
  });

  it('should apply a bulk "use this device for all" choice as a GLOBAL preference (wins for auto-resolved people too)', () => {
    const onResolve = jest.fn();
    const conflicts = [
      conflict({ key: 'email:a@x.com', name: 'A' }),
      conflict({ key: 'email:b@x.com', name: 'B' }),
    ];
    const tree = render(<CircleConflictResolver conflicts={conflicts} onResolve={onResolve} />);

    act(() => button(tree, /use this device for everyone/i).props.onPress());
    act(() => button(tree, /keep these choices/i).props.onPress());

    // Emits the per-person picks AND the reserved global '*' key so the merge applies "this device"
    // even to people who were auto-resolved to the other device (because it had them pinned) and thus
    // never shown here — the core of the "chose mobile grouping but it didn't stick" fix.
    expect(onResolve).toHaveBeenCalledWith({ 'email:a@x.com': 'local', 'email:b@x.com': 'local', '*': 'local' });
  });

  it('should scope the bulk buttons with a section label rather than repeating "for all" on each', () => {
    // The visible labels stay short so they fit the half-width pills on one line; the spoken labels
    // keep the full scope for anyone who lands on a button without having heard the section label.
    const tree = render(<CircleConflictResolver conflicts={[conflict()]} onResolve={jest.fn()} />);

    const scopeLabel = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Use for all',
    );
    const thisDevice = button(tree, /use this device for everyone/i);
    const otherDevice = button(tree, /use your other device for everyone/i);

    expect(scopeLabel.length).toBeGreaterThan(0);
    expect(textOf(thisDevice)).toBe('This device');
    expect(textOf(otherDevice)).toBe('Other device');
  });

  it('should pre-select the suggested side for an auto-resolvable (one-side-locked) conflict', () => {
    const onResolve = jest.fn();
    const tree = render(
      <CircleConflictResolver
        conflicts={[conflict({ locked: 'local', suggested: 'local' })]}
        onResolve={onResolve}
      />,
    );

    // Already chosen from the suggestion → submitting immediately resolves to that side.
    act(() => button(tree, /keep these choices/i).props.onPress());

    expect(onResolve).toHaveBeenCalledWith({ 'email:a@x.com': 'local' });
  });

  it('should surface a person pinned on the OTHER device and let "use this device for all" flip them', () => {
    // REGRESSION: this case (remote pinned, local not) used to be auto-resolved to the remote side and
    // hidden — so the resolver never showed it and the user couldn't reassign it. Now it renders,
    // pre-seeded to the pinned (remote) side, and the global bulk choice can override it to this device.
    const onResolve = jest.fn();
    const tree = render(
      <CircleConflictResolver
        conflicts={[conflict({ locked: 'remote', suggested: 'remote' })]}
        onResolve={onResolve}
      />,
    );

    act(() => button(tree, /use this device for everyone/i).props.onPress());
    act(() => button(tree, /keep these choices/i).props.onPress());

    expect(onResolve).toHaveBeenCalledWith({ 'email:a@x.com': 'local', '*': 'local' });
  });
});
