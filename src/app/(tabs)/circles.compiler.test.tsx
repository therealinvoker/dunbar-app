/// <reference types="jest" />
//
// REACT-COMPILER reproduction suite. Runs ONLY under the "react-compiler" jest
// project (see package.json ▸ jest.projects), whose transform compiles the
// Circles screen with babel-preset-expo's React Compiler ENABLED — exactly like
// the shipped Metro build, and unlike the default jest-expo transform.
//
// This is the divergence that let every prior "Jest green" undo fix still fail on
// device: the compiler memoises the list-row children, so a single Undo tap did
// not re-render the moved card back into its origin circle. The device-faithful
// data test in `circles.test.tsx` passes with the compiler OFF; the SAME scenario
// below must reproduce the freeze with the compiler ON, then pass after the fix.

import {
  act,
  cardFor,
  InteractionManager,
  makePerson,
  pendingUndoButton,
  render,
  renderedCirclesFor,
  setCircleQuiet,
  setMockPeople,
  setMockSettings,
  undoingStrips,
  getMockPeople,
} from '@/test-support/circles-screen-harness';

import { getUndoDebugEvents } from '@/lib/undo-debug';

describe('Circles ▸ react-compiler ▸ Undo re-buckets the RENDERED board on the first tap', () => {
  afterEach(() => {
    setMockPeople([]);
    setMockSettings({});
    (setCircleQuiet as jest.Mock).mockReset();
  });

  it('single Undo tap moves the card OUT of the destination and back to its origin ring — no timers/interactions drained', () => {
    jest.useFakeTimers();
    try {
      setMockPeople([makePerson('p1', 'Ada Lovelace', 'inner')]);

      // Device-faithful: the quiet write moves the person AND hands back a fresh
      // people array (like `listPeople` after the reload), so `visiblePeople`
      // recomputes and the board actually re-buckets.
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        setMockPeople(getMockPeople().map((p) => (p.id === id ? { ...p, circle } : p)));
      });

      const tree = render();
      const inner = cardFor(tree, 'inner');
      expect(inner).toBeDefined();

      // Commit a swipe move inner → close. The write moves p1 to `close`; the
      // resulting render shows the strip in `inner` AND p1's card in `close`.
      act(() => {
        inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
      });
      expect(pendingUndoButton(tree)).toBeDefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);

      // Freeze the deferred revert so ONLY the optimistic on-tap re-render is under
      // test: capture (don't run) the interaction task and never advance timers, so
      // the DB write + reload cannot be what returns the card.
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          void task;
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });
      (setCircleQuiet as jest.Mock).mockClear();

      const undo = pendingUndoButton(tree);
      act(() => {
        undo!.props.onAccessibilityTap();
      });

      // The deferred revert did NOT run (no write, interactions not drained)…
      expect(setCircleQuiet as jest.Mock).not.toHaveBeenCalled();
      // …yet the RENDERED board already reflects the undo: the strip is gone, and
      // p1's card is back in `inner` and NO LONGER in `close`.
      expect(pendingUndoButton(tree)).toBeUndefined();
      expect(undoingStrips(tree).length).toBe(0);
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

      // The REVEAL breadcrumb proves the board RE-BUCKETED the reverted card into
      // its origin circle's list data on this tap — the exact signal the next
      // device run needs to separate a JS-render freeze from a native one.
      expect(getUndoDebugEvents().some((e) => e.line.startsWith('REVEAL cont@inner'))).toBe(true);

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('the DEFERRED reload path alone also returns the card to its origin ring', () => {
    jest.useFakeTimers();
    try {
      setMockPeople([makePerson('p1', 'Ada Lovelace', 'inner')]);
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        setMockPeople(getMockPeople().map((p) => (p.id === id ? { ...p, circle } : p)));
      });

      const tree = render();
      const inner = cardFor(tree, 'inner');
      act(() => {
        inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
      });
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);

      // Run the deferred revert immediately (this is the reload path: setCircleQuiet
      // writes `inner` back and hands back a fresh people array).
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') (task as () => void)();
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      const undo = pendingUndoButton(tree);
      act(() => {
        undo!.props.onAccessibilityTap();
      });

      expect(setCircleQuiet as jest.Mock).toHaveBeenCalledWith('p1', 'inner');
      expect(pendingUndoButton(tree)).toBeUndefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});

// COMPILER-ON regression for re-swiping the SAME contact into the SAME circle.
// Under the React Compiler (as shipped), the board's row children are memoised, so
// a stale `revertedCircles` override reactivating on the second commit is exactly
// the kind of subtle re-render dependency a compiled build can get wrong. This
// mirrors the default-project guard: after commit→undo→commit(same id,same target)
// the destination card must render (the override was cleared in `onMoveCommit`),
// and the SECOND undo must return the card to its origin — for N cycles.
describe('Circles ▸ react-compiler ▸ re-commit to same circle does not reactivate a stale undo override', () => {
  afterEach(() => {
    setMockPeople([]);
    setMockSettings({});
    (setCircleQuiet as jest.Mock).mockReset();
  });

  it('destination card renders after the SECOND commit, and the SECOND undo returns it — for N cycles', () => {
    jest.useFakeTimers();
    try {
      setMockPeople([makePerson('p1', 'Ada Lovelace', 'close')]);
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        setMockPeople(getMockPeople().map((p) => (p.id === id ? { ...p, circle } : p)));
      });
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') (task as () => void)();
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      const tree = render();

      for (let cycle = 1; cycle <= 4; cycle++) {
        act(() => {
          cardFor(tree, 'close')!.props.onMove('p1', 'close', 'Ada Lovelace', 'inner', 0);
        });
        // Fresh move each cycle: the card is at the destination, never snapped back
        // out by a leftover override from the previous undo.
        expect(pendingUndoButton(tree)).toBeDefined();
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

        act(() => {
          pendingUndoButton(tree)!.props.onAccessibilityTap();
        });
        act(() => {
          jest.advanceTimersByTime(64);
        });
        expect(pendingUndoButton(tree)).toBeUndefined();
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);
      }

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
