/// <reference types="jest" />
import {
  CLOSENESS_SHOW_MORE_BATCH,
  CLOSENESS_TOP_COUNT,
  type ClosenessPerson,
  groupClosenessByCircle,
  hasMore,
  nextVisibleCount,
} from './closeness-by-circle';

const person = (id: string, name: string, circle: string, score: number): ClosenessPerson => ({
  id,
  name,
  circle,
  score,
});

// Closest → most distant, matching the app's circle registry order.
const ORDER = ['inner', 'close', 'friends', 'acquaintances', 'network'];

describe('groupClosenessByCircle', () => {
  it('should return an empty list when there are no people', () => {
    const result = groupClosenessByCircle([], ORDER);

    expect(result).toEqual([]);
  });

  it('should group people by their circle', () => {
    const people = [
      person('a', 'Alice', 'friends', 10),
      person('b', 'Bob', 'inner', 20),
      person('c', 'Carol', 'friends', 5),
    ];

    const result = groupClosenessByCircle(people, ORDER);
    const byCircle = Object.fromEntries(result.map((g) => [g.circle, g.people.map((p) => p.id)]));

    expect(byCircle.friends).toEqual(['a', 'c']);
    expect(byCircle.inner).toEqual(['b']);
  });

  it('should pin the Network circle first, then the remaining circles in order', () => {
    const people = [
      person('a', 'Alice', 'inner', 10),
      person('b', 'Bob', 'network', 3),
      person('c', 'Carol', 'friends', 7),
    ];

    const result = groupClosenessByCircle(people, ORDER);
    const order = result.map((g) => g.circle);

    expect(order).toEqual(['network', 'inner', 'friends']);
  });

  it('should pin the Network circle LAST and keep the rest in order when networkLastKey is set', () => {
    const people = [
      person('a', 'Alice', 'inner', 10),
      person('b', 'Bob', 'network', 3),
      person('c', 'Carol', 'friends', 7),
    ];

    const result = groupClosenessByCircle(people, ORDER, { networkLastKey: 'network' });
    const order = result.map((g) => g.circle);

    expect(order).toEqual(['inner', 'friends', 'network']);
  });

  it('should append data-only circles before the pinned-last Network circle', () => {
    const people = [
      person('a', 'Alice', 'inner', 10),
      person('b', 'Bob', 'network', 3),
      person('z', 'Zed', 'zeta', 1),
    ];

    const result = groupClosenessByCircle(people, ORDER, { networkLastKey: 'network' });
    const order = result.map((g) => g.circle);

    expect(order).toEqual(['inner', 'zeta', 'network']);
  });

  it('should sort each circle by score descending, breaking ties by name then id', () => {
    const people = [
      person('a', 'Alice', 'friends', 5),
      person('b', 'Bob', 'friends', 12),
      person('z', 'Zoe', 'friends', 12),
      person('m', 'Mona', 'friends', 8),
    ];

    const result = groupClosenessByCircle(people, ORDER);
    const [friends] = result;

    expect(friends.people.map((p) => p.id)).toEqual(['b', 'z', 'm', 'a']);
  });

  it('should treat a missing score as zero when ranking', () => {
    const people = [
      { id: 'a', name: 'Alice', circle: 'friends' },
      person('b', 'Bob', 'friends', 4),
    ];

    const result = groupClosenessByCircle(people, ORDER);

    expect(result[0].people.map((p) => p.id)).toEqual(['b', 'a']);
  });

  it('should append circles found only in the data, sorted, after the known order', () => {
    const people = [
      person('a', 'Alice', 'inner', 10),
      person('z', 'Zed', 'zeta', 1),
      person('c', 'Cam', 'circle_custom', 2),
    ];

    const result = groupClosenessByCircle(people, ORDER);
    const order = result.map((g) => g.circle);

    expect(order).toEqual(['inner', 'circle_custom', 'zeta']);
  });

  it('should omit circles with no people', () => {
    const people = [person('a', 'Alice', 'friends', 10)];

    const result = groupClosenessByCircle(people, ORDER);

    expect(result).toHaveLength(1);
    expect(result[0].circle).toBe('friends');
  });

  it('should not mutate the input array', () => {
    const people = [person('a', 'Alice', 'friends', 5), person('b', 'Bob', 'friends', 12)];
    const snapshot = JSON.parse(JSON.stringify(people));

    groupClosenessByCircle(people, ORDER);

    expect(people).toEqual(snapshot);
  });
});

describe('closeness "top N + more" slicing', () => {
  it('should default the top count to 10 and the batch to 10', () => {
    expect(CLOSENESS_TOP_COUNT).toBe(10);
    expect(CLOSENESS_SHOW_MORE_BATCH).toBe(10);
  });

  it('should report more rows only while the shown count trails the total', () => {
    const moreWhenTrailing = hasMore(25, CLOSENESS_TOP_COUNT);
    const noMoreWhenEqual = hasMore(10, 10);
    const noMoreWhenPast = hasMore(8, 10);

    expect(moreWhenTrailing).toBe(true);
    expect(noMoreWhenEqual).toBe(false);
    expect(noMoreWhenPast).toBe(false);
  });

  it('should reveal one more batch per Show more, clamped to the total', () => {
    const afterFirst = nextVisibleCount(CLOSENESS_TOP_COUNT, 25);
    const afterSecond = nextVisibleCount(afterFirst, 25);

    expect(afterFirst).toBe(20);
    expect(afterSecond).toBe(25);
  });

  it('should never exceed the total on the final Show more', () => {
    const clamped = nextVisibleCount(10, 13);

    expect(clamped).toBe(13);
  });
});
