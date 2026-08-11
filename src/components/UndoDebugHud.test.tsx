/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { noteCommit, noteRootTouch } from '@/lib/undo-debug';

import { UndoDebugHud } from './UndoDebugHud';

// TEMPORARY: guards the GLOBAL Undo diagnostic HUD (remove with the bug). The only
// contract that matters is that the overlay renders and can NEVER capture a touch —
// otherwise it would corrupt the very interaction it is meant to measure — and that
// it stays live (reflecting the shared buffer) without crashing.

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<UndoDebugHud />);
  });
  return tree;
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
});
