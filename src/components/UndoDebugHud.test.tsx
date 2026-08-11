/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { getUndoDebugCounters, noteCommit, noteRootTouch } from '@/lib/undo-debug';

import { UndoDebugHud } from './UndoDebugHud';

// TEMPORARY: guards the GLOBAL Undo diagnostic HUD (remove with the bug). The
// contracts that matter: the overlay renders and can NEVER capture a touch
// (otherwise it would corrupt the very interaction it measures), and — the exact
// regression that shipped broken under the React Compiler — its displayed numbers
// stay LIVE, reflecting the shared buffer after an event is noted.

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<UndoDebugHud />);
  });
  return tree;
}

/**
 * Flatten every primitive (string/number) leaf of a react-test-renderer JSON tree
 * into one string. The header renders `rt:` and its count as SEPARATE Text
 * children, so this rejoins them ("rt:" + 9 → "rt:9") for a substring assertion.
 */
function flatten(node: TestRenderer.ReactTestRendererJSON | TestRenderer.ReactTestRendererJSON[] | string | number | null): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flatten).join('');
  return node.children ? node.children.map(flatten).join('') : '';
}

describe('UndoDebugHud', () => {
  it('renders a non-interactive (pointerEvents="none") overlay without crashing', () => {
    const tree = render();

    // The HUD header always renders; its label is split across template children.
    const [head] = tree.root.findAll(
      (n) =>
        Array.isArray(n.props.children) &&
        n.props.children.some((c: unknown) => typeof c === 'string' && c.includes('UNDO DBG')),
    );
    expect(head).toBeTruthy();
    // The wrapping overlay must be pointer-transparent so it can't eat Undo taps.
    expect(head!.parent!.props.pointerEvents).toBe('none');

    act(() => tree.unmount());
  });

  it('reflects shared-buffer events pushed from the data + UI layers', () => {
    const tree = render();

    act(() => {
      noteRootTouch();
      noteCommit('abcd1234', 'inner', false);
    });

    const json = JSON.stringify(tree.toJSON());
    // A commit event line surfaces (proves the shared buffer feeds this overlay).
    expect(json).toContain('COMMIT');

    act(() => tree.unmount());
  });

  // THE regression that shipped silently broken: the HUD memoized its reads under
  // the React Compiler and froze every counter at its first value. Assert the
  // DISPLAYED number tracks the live counter after an event is noted.
  it('re-renders the DISPLAYED counter when a counter is bumped (frozen-HUD regression)', () => {
    const tree = render();

    const before = getUndoDebugCounters().rootTouches;
    // The value must actually be on screen before the change, so the assertion
    // afterwards is proving a re-render, not a coincidental match.
    expect(flatten(tree.toJSON())).toContain(`rt:${before}`);

    act(() => {
      noteRootTouch();
    });

    const after = getUndoDebugCounters().rootTouches;
    expect(after).toBe(before + 1);
    // The overlay now shows the NEW number — the display is live again.
    expect(flatten(tree.toJSON())).toContain(`rt:${after}`);

    act(() => tree.unmount());
  });
});
