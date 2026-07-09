/// <reference types="jest" />

import {
  circleListKey,
  isMovingFarther,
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
    const label = pendingMoveLabel('close', 'friends');

    expect(label).toBe('→  Friends');
  });

  it('should suffix an arrow when moving closer', () => {
    const label = pendingMoveLabel('friends', 'close');

    expect(label).toBe('Close  ←');
  });
});

describe('upsertPendingMove / removePendingMove', () => {
  // Pending entries are confirm-strip state only; setCircle already ran on swipe.
  const moveA: PendingMove = {
    id: 'a',
    from: 'inner',
    to: 'close',
    name: 'Ada',
  };
  const moveB: PendingMove = {
    id: 'b',
    from: 'friends',
    to: 'acquaintances',
    name: 'Bea',
  };

  it('should support multiple pending moves by id', () => {
    const withA = upsertPendingMove(new Map(), moveA);
    const withBoth = upsertPendingMove(withA, moveB);

    expect(withBoth.size).toBe(2);
    expect(withBoth.get('a')).toEqual(moveA);
    expect(withBoth.get('b')).toEqual(moveB);
  });

  it('should replace an existing pending move for the same id', () => {
    const replaced: PendingMove = { ...moveA, to: 'friends' };
    const withA = upsertPendingMove(new Map(), moveA);
    const next = upsertPendingMove(withA, replaced);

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
