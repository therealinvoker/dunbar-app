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
    committedAt: 0,
  };

  it('should prefix pending when the id has a strip in this circle', () => {
    const pending = upsertPendingMove(new Map(), move);
    const key = circleListKey('a', 'close', pending);

    expect(key).toBe('pending:a');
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
