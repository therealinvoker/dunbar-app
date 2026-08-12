/// <reference types="jest" />

import {
  circleListKey,
  insertPendingGhost,
  isMovingFarther,
  pendingHoldRemaining,
  pendingMoveLabel,
  removePendingMove,
  upsertPendingMove,
  type PendingMove,
} from './pending-move';

describe('isMovingFarther', () => {
  it('should be true when moving toward a more distant circle', () => {
    const farther = isMovingFarther('inner', 'friends');

    expect(farther).toBe(true);
  });

  it('should be false when moving toward a closer circle', () => {
    const farther = isMovingFarther('friends', 'close');

    expect(farther).toBe(false);
  });
});

describe('pendingMoveLabel', () => {
  it('should prefix an arrow when moving farther', () => {
    const label = pendingMoveLabel('close', 'friends', 'Friends');

    expect(label).toBe('→  Friends');
  });

  it('should suffix an arrow when moving closer', () => {
    const label = pendingMoveLabel('friends', 'close', 'Close');

    expect(label).toBe('Close  ←');
  });
});

describe('upsertPendingMove / removePendingMove', () => {
  const moveA: PendingMove = {
    id: 'a',
    from: 'close',
    to: 'inner',
    name: 'Ada',
    fromIndex: 0,
    committedAt: 1000,
  };
  const moveB: PendingMove = {
    id: 'b',
    from: 'friends',
    to: 'close',
    name: 'Bea',
    fromIndex: 2,
    committedAt: 2000,
  };

  it('should support multiple pending moves by id', () => {
    const next = upsertPendingMove(upsertPendingMove(new Map(), moveA), moveB);

    expect(next.size).toBe(2);
    expect(next.get('a')).toEqual(moveA);
    expect(next.get('b')).toEqual(moveB);
  });

  it('should replace an existing pending move for the same id', () => {
    const replaced: PendingMove = { ...moveA, to: 'friends', fromIndex: 1 };
    const next = upsertPendingMove(upsertPendingMove(new Map(), moveA), replaced);

    expect(next.size).toBe(1);
    expect(next.get('a')?.to).toBe('friends');
  });

  it('should remove a pending move and leave others intact', () => {
    const withBoth = upsertPendingMove(upsertPendingMove(new Map(), moveA), moveB);
    const after = removePendingMove(withBoth, 'a');

    expect(after.has('a')).toBe(false);
    expect(after.get('b')).toEqual(moveB);
  });

  it('should return the same map when removing a missing id', () => {
    const empty = new Map<string, PendingMove>();
    const result = removePendingMove(empty, 'missing');

    expect(result).toBe(empty);
  });
});

describe('circleListKey', () => {
  const move: PendingMove = {
    id: 'a',
    from: 'close',
    to: 'inner',
    name: 'Ada',
    fromIndex: 3,
    committedAt: 1234,
  };

  it('should prefix pending AND include committedAt when the id has a strip in this circle', () => {
    const pending = upsertPendingMove(new Map(), move);
    const key = circleListKey('a', 'close', pending);

    // Per-commit-unique key: the `committedAt` suffix is what stops FlatList from
    // recycling last cycle's retired cell (and its stale gesture handler) back in.
    expect(key).toBe('pending:a:1234');
  });

  it('should return the plain id in the destination circle', () => {
    const pending = upsertPendingMove(new Map(), move);
    const key = circleListKey('a', 'inner', pending);

    expect(key).toBe('a');
  });

  it('should return the plain id when there is no pending move', () => {
    const key = circleListKey('a', 'close', new Map());

    expect(key).toBe('a');
  });

  // THE ROOT-CAUSE FIX for the "every other Undo does nothing" bug: swiping the
  // SAME contact into the SAME circle across consecutive commit→undo cycles must
  // yield a DIFFERENT pending key each cycle. A recurring key (`pending:a`) let
  // FlatList reuse the pooled cell it retired last cycle, whose remounted
  // `GestureDetector` was bound to a stale/detached native view and received no
  // touches. Because `committedAt` is fresh per commit, the key never recurs, so a
  // recycled cell can never be reused for the strip.
  it('should produce a DISTINCT pending key for each successive commit of the same id/circle', () => {
    // Two commits of the same contact to the same circle, one undo apart, differ
    // only by their commit timestamp (as they do on device: `committedAt: Date.now()`).
    const first = circleListKey('a', 'close', upsertPendingMove(new Map(), { ...move, committedAt: 1000 }));
    const second = circleListKey('a', 'close', upsertPendingMove(new Map(), { ...move, committedAt: 2000 }));

    expect(first).toBe('pending:a:1000');
    expect(second).toBe('pending:a:2000');
    expect(first).not.toBe(second);
  });

  it('should leave the NON-pending (plain-id) key unchanged so only strip rows get the unique key', () => {
    const pending = upsertPendingMove(new Map(), move);

    // The moved contact's DESTINATION row and every unrelated row keep their plain
    // id key — cells for those are still recycled normally (only the strip is forced fresh).
    expect(circleListKey('a', 'inner', pending)).toBe('a');
    expect(circleListKey('b', 'close', pending)).toBe('b');
  });
});

describe('insertPendingGhost', () => {
  it('should insert at the captured index', () => {
    const list = insertPendingGhost(['a', 'b', 'c'], 'ghost', 1);

    expect(list).toEqual(['a', 'ghost', 'b', 'c']);
  });

  it('should clamp past the end to append', () => {
    const list = insertPendingGhost(['a'], 'ghost', 99);

    expect(list).toEqual(['a', 'ghost']);
  });

  it('should clamp negative indexes to 0', () => {
    const list = insertPendingGhost(['a'], 'ghost', -2);

    expect(list).toEqual(['ghost', 'a']);
  });
});

describe('pendingHoldRemaining', () => {
  it('should return the full hold immediately after commit', () => {
    const remaining = pendingHoldRemaining(1000, 1400, 1000);

    expect(remaining).toBe(1400);
  });

  it('should resume the countdown from elapsed time (survives remount)', () => {
    const remaining = pendingHoldRemaining(1000, 1400, 1600);

    expect(remaining).toBe(800);
  });

  it('should clamp to zero once the hold has elapsed', () => {
    const remaining = pendingHoldRemaining(1000, 1400, 5000);

    expect(remaining).toBe(0);
  });

  // Rapid multi-delete: each pending strip's dissolve is anchored to its OWN
  // `committedAt`, so several fired in quick succession each schedule on their
  // own independent hold rather than collapsing onto a single shared timer.
  it('should schedule each rapid delete independently from its own committedAt', () => {
    const HOLD = 5000;
    const FADE = 350;
    const now = 3000;
    // Three deletes committed 200ms apart (a quick right-swipe burst).
    const committedAts = [2000, 2200, 2400];

    const delays = committedAts.map((c) => pendingHoldRemaining(c, HOLD, now) + FADE);

    expect(delays).toEqual([4350, 4550, 4750]);
    // Distinct schedules — no two strips share a dissolve deadline.
    expect(new Set(delays).size).toBe(delays.length);
  });
});
