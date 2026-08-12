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
  cardForId,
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
      // resulting render shows p1's card in `close` and the bottom Undo snackbar.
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
        undo!.props.onPress();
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
        undo!.props.onPress();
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
          pendingUndoButton(tree)!.props.onPress();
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

// EXACT user repro of the "every other Undo does nothing" alternation, run under
// the shipped React Compiler transform: TWO full swipe→undo cycles back-to-back on
// the SAME contact, asserting BOTH undos revert — at the REPOSITORY layer
// (`setCircleQuiet` writes the origin circle back, the dispatch-only outcome) AND
// on the rendered board (the card returns to its origin ring, strip gone). This is
// the closest JS-level reproduction available: the compiler memoises the list-row
// children — the very divergence that let earlier "Jest green" undo fixes still
// fail on device — so a stale `revertedCircles` override or a pending-move map that
// failed to clear on the second cycle would surface here.
//
// FIDELITY CAVEAT (honest scope): the original device failure was at the NATIVE
// layer — VirtualizedList cell recycling + react-native-gesture-handler binding an
// in-row strip's tap to a recycled/detached native view tag on ALTERNATE cycles,
// so the second strip's gesture was stale and the raw touch never reached the
// handler. The STRUCTURAL fix moves the Undo affordance OUT of the list into a
// top-level bottom snackbar (a plain `Pressable`, not an in-row `GestureDetector`),
// so there is no recycled cell or rebound native tag to go stale — the bug's
// root cause is removed architecturally. This JS test cannot reproduce the native
// recycling that the fix eliminates (there is no VirtualizedList recycling here,
// the RNGH mock is inert), so it invokes the snackbar's Undo directly via
// `onPress`. It therefore guards the JS-level undo CONTRACT (pending-move map
// clears each cycle, the optimistic override never goes stale, the deferred revert
// write lands once per cycle) across two back-to-back cycles.
describe('Circles ▸ react-compiler ▸ two back-to-back swipe→undo cycles both revert (exact alternation repro)', () => {
  afterEach(() => {
    setMockPeople([]);
    setMockSettings({});
    (setCircleQuiet as jest.Mock).mockReset();
  });

  it('reverts on the FIRST undo and AGAIN on the SECOND — board and repository both return the contact to its origin', () => {
    jest.useFakeTimers();
    try {
      setMockPeople([makePerson('p1', 'Ada Lovelace', 'inner')]);
      // Device-faithful quiet write: mutate the people array (a fresh object for the
      // moved row) exactly like `listPeople` after a reload, so `visiblePeople`
      // recomputes and the board actually re-buckets between cycles.
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        setMockPeople(getMockPeople().map((p) => (p.id === id ? { ...p, circle } : p)));
      });
      // Fast on-device path: run the deferred revert the instant it is scheduled, so
      // each undo's repository write lands within the cycle.
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') (task as () => void)();
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      const tree = render();

      // Two full swipe→undo cycles in a row on the SAME contact (inner → close →
      // undo → inner …). The SECOND cycle is the one that alternately failed on
      // device; here it must behave identically to the first.
      for (let cycle = 1; cycle <= 2; cycle++) {
        (setCircleQuiet as jest.Mock).mockClear();

        // Arrange + Act: swipe the contact from its origin ring to `close`.
        act(() => {
          cardForId(tree, 'p1')!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
        });
        // Assert the move committed: strip up, card at the destination, write made.
        expect(pendingUndoButton(tree)).toBeDefined();
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);
        expect((setCircleQuiet as jest.Mock).mock.calls).toContainEqual(['p1', 'close']);

        // Act: press Undo.
        act(() => {
          pendingUndoButton(tree)!.props.onPress();
        });
        act(() => {
          jest.advanceTimersByTime(64);
        });

        // Assert the undo reverted on BOTH cycles: strip gone (no lingering
        // "Undoing…"), card back in its origin ring, and the revert write persisted.
        expect(pendingUndoButton(tree)).toBeUndefined();
        expect(undoingStrips(tree).length).toBe(0);
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);
        expect((setCircleQuiet as jest.Mock).mock.calls).toContainEqual(['p1', 'inner']);
      }

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
