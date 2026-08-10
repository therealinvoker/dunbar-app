/// <reference types="jest" />
import {
  addedLabelTimestamp,
  BUILTIN_CIRCLE_ORDER,
  BUILTIN_CIRCLES,
  type CircleDef,
  circleAtDistance,
  circleRank,
  deriveTint,
  farSwipeSteps,
  farSwipeTargets,
  INTAKE_CIRCLE,
  INTAKE_CIRCLE_KEY,
  insertCircle,
  mixHex,
  neighborKey,
  orderedKeys,
  overdueCardTint,
  resequence,
  ringCircles,
  sameCircleOrder,
  setRingOrder,
  sortCircles,
  visibleCircleOrder,
} from './circles';

const custom = (over: Partial<CircleDef>): CircleDef => ({
  key: 'k',
  label: 'K',
  shortLabel: 'K',
  position: 0,
  cadenceDays: 30,
  isBuiltin: false,
  isTerminal: false,
  ...over,
});

describe('addedLabelTimestamp', () => {
  const CREATED = 1_000_000;
  const ENTERED = 5_000_000;
  const LAST = 9_000_000;

  it('should use enteredNewAt for an intake person (time-in-intake, not import age)', () => {
    const ts = addedLabelTimestamp({
      circle: INTAKE_CIRCLE_KEY,
      createdAt: CREATED,
      enteredNewAt: ENTERED,
      lastContactAt: LAST,
    });

    expect(ts).toBe(ENTERED);
  });

  it('should fall back to createdAt for an intake person with no enteredNewAt (legacy row)', () => {
    const ts = addedLabelTimestamp({
      circle: INTAKE_CIRCLE_KEY,
      createdAt: CREATED,
      enteredNewAt: null,
      lastContactAt: LAST,
    });

    expect(ts).toBe(CREATED);
  });

  it('should ignore enteredNewAt for a non-intake person and keep the true add date', () => {
    const ts = addedLabelTimestamp({
      circle: 'network',
      createdAt: CREATED,
      enteredNewAt: ENTERED,
      lastContactAt: LAST,
    });

    expect(ts).toBe(CREATED);
  });

  it('should fall back to lastContactAt when createdAt is absent', () => {
    const ts = addedLabelTimestamp({
      circle: 'network',
      createdAt: null,
      lastContactAt: LAST,
    });

    expect(ts).toBe(LAST);
  });
});

describe('BUILTIN_CIRCLES', () => {
  it('should seed the five built-ins in the closest→distant order', () => {
    const keys = orderedKeys(BUILTIN_CIRCLES);

    expect(keys).toEqual(['inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should keep Network as the terminal group with no cadence and Inner limited to 5', () => {
    const network = BUILTIN_CIRCLES.find((d) => d.key === 'network');
    const inner = BUILTIN_CIRCLES.find((d) => d.key === 'inner');

    expect(network?.isTerminal).toBe(true);
    expect(network?.cadenceDays).toBe(0);
    expect(inner?.softLimit).toBe(5);
  });

  it('should surface the ranked-ring soft limits as the cumulative quota caps (10/50/200)', () => {
    const close = BUILTIN_CIRCLES.find((d) => d.key === 'close');
    const friends = BUILTIN_CIRCLES.find((d) => d.key === 'friends');
    const acquaintances = BUILTIN_CIRCLES.find((d) => d.key === 'acquaintances');

    expect(close?.softLimit).toBe(10);
    expect(friends?.softLimit).toBe(50);
    expect(acquaintances?.softLimit).toBe(200);
  });
});

describe('sortCircles', () => {
  it('should force the terminal circle last even with a stale position', () => {
    const defs = [
      custom({ key: 'net', position: 1, isTerminal: true }),
      custom({ key: 'a', position: 2 }),
      custom({ key: 'b', position: 3 }),
    ];

    const sorted = sortCircles(defs).map((d) => d.key);

    expect(sorted).toEqual(['a', 'b', 'net']);
  });
});

describe('ringCircles', () => {
  it('should exclude the terminal circle', () => {
    const rings = ringCircles(BUILTIN_CIRCLES).map((d) => d.key);

    expect(rings).toEqual(['inner', 'close', 'friends', 'acquaintances']);
  });
});

describe('intake circle (New)', () => {
  const withIntake: CircleDef[] = [...BUILTIN_CIRCLES, INTAKE_CIRCLE];

  it('should define a non-terminal built-in keyed "new" with no cadence', () => {
    expect(INTAKE_CIRCLE_KEY).toBe('new');
    expect(INTAKE_CIRCLE.isBuiltin).toBe(true);
    expect(INTAKE_CIRCLE.isTerminal).toBe(false);
    expect(INTAKE_CIRCLE.cadenceDays).toBe(0);
  });

  it('should title the intake circle "New Friends" while keeping the key "new"', () => {
    expect(INTAKE_CIRCLE.key).toBe('new');
    expect(INTAKE_CIRCLE.label).toBe('New Friends');
  });

  it('should pin the intake circle first and the terminal circle last', () => {
    const keys = orderedKeys(withIntake);

    expect(keys).toEqual(['new', 'inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should force intake first even with a stale/high stored position', () => {
    const defs = [
      custom({ key: 'network', position: 0, isTerminal: true }),
      custom({ key: 'new', position: 99 }),
      custom({ key: 'inner', position: 1 }),
    ];

    const keys = sortCircles(defs).map((d) => d.key);

    expect(keys).toEqual(['new', 'inner', 'network']);
  });

  it('should exclude the intake circle from the reorderable rings', () => {
    const rings = ringCircles(withIntake).map((d) => d.key);

    expect(rings).toEqual(['inner', 'close', 'friends', 'acquaintances']);
  });
});

describe('visibleCircleOrder', () => {
  const order = ['new', 'inner', 'close', 'friends', 'acquaintances', 'network'];

  it('should hide the intake circle when it has no members', () => {
    const visible = visibleCircleOrder(order, { new: 0, inner: 3, network: 10 });

    expect(visible).toEqual(['inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should show the intake circle first when it has members', () => {
    const visible = visibleCircleOrder(order, { new: 2, inner: 3 });

    expect(visible).toEqual(['new', 'inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should treat a missing intake count as empty (hidden)', () => {
    const visible = visibleCircleOrder(order, {});

    expect(visible).toEqual(['inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should always keep every non-intake circle regardless of count', () => {
    const visible = visibleCircleOrder(['inner', 'network'], { inner: 0, network: 0 });

    expect(visible).toEqual(['inner', 'network']);
  });
});

describe('sameCircleOrder', () => {
  it('should treat a rebuilt-but-identical order as unchanged', () => {
    // The case that matters: a sync bumps the store, both surfaces recompute their page order
    // from fresh data, and the result is a NEW array naming the same rings in the same
    // sequence. Their realign effects skip on this, so it must not read as a reorder.
    const same = sameCircleOrder(
      ['inner', 'close', 'network'],
      [...['inner', 'close', 'network']],
    );
    const identical = sameCircleOrder(BUILTIN_CIRCLE_ORDER, BUILTIN_CIRCLE_ORDER);

    expect(same).toBe(true);
    expect(identical).toBe(true);
  });

  it('should detect the intake page arriving at the front', () => {
    const changed = sameCircleOrder(
      ['inner', 'close', 'network'],
      ['new', 'inner', 'close', 'network'],
    );

    expect(changed).toBe(false);
  });

  it('should detect a circle dropping out', () => {
    const changed = sameCircleOrder(['new', 'inner', 'close'], ['inner', 'close']);

    expect(changed).toBe(false);
  });

  it('should detect a resequence that keeps the same members', () => {
    // Same length AND same set — only the positions moved, which is exactly the shift the
    // realign exists to compensate for, so a length/set check alone would miss it.
    const changed = sameCircleOrder(['inner', 'close', 'network'], ['close', 'inner', 'network']);

    expect(changed).toBe(false);
  });

  it('should treat two empty orders as unchanged', () => {
    const same = sameCircleOrder([], []);

    expect(same).toBe(true);
  });
});

describe('neighborKey', () => {
  const keys = orderedKeys(BUILTIN_CIRCLES);

  it('should return the closer neighbour', () => {
    const closer = neighborKey(keys, 'friends', 'closer');

    expect(closer).toBe('close');
  });

  it('should return the more-distant neighbour', () => {
    const distant = neighborKey(keys, 'friends', 'distant');

    expect(distant).toBe('acquaintances');
  });

  it('should return null past the closest edge', () => {
    const closer = neighborKey(keys, 'inner', 'closer');

    expect(closer).toBeNull();
  });

  it('should return null past the most-distant edge', () => {
    const distant = neighborKey(keys, 'network', 'distant');

    expect(distant).toBeNull();
  });
});

describe('circleAtDistance', () => {
  const keys = orderedKeys(BUILTIN_CIRCLES);

  it('should step inward for negative distance', () => {
    const target = circleAtDistance(keys, 'friends', -2);

    expect(target).toBe('inner');
  });

  it('should step outward for positive distance', () => {
    const target = circleAtDistance(keys, 'inner', 3);

    expect(target).toBe('acquaintances');
  });

  it('should clamp to the closest end', () => {
    const target = circleAtDistance(keys, 'close', -5);

    expect(target).toBe('inner');
  });

  it('should clamp to the most-distant end', () => {
    const target = circleAtDistance(keys, 'friends', 10);

    expect(target).toBe('network');
  });
});

describe('farSwipeSteps', () => {
  it('should be 0 below the first-step threshold', () => {
    const steps = farSwipeSteps(60, 92, 50);

    expect(steps).toBe(0);
  });

  it('should be 1 at the first threshold', () => {
    const steps = farSwipeSteps(92, 92, 50);

    expect(steps).toBe(1);
  });

  it('should add a step per smaller band beyond the first', () => {
    const two = farSwipeSteps(92 + 50, 92, 50);
    const three = farSwipeSteps(92 + 100, 92, 50);

    expect(two).toBe(2);
    expect(three).toBe(3);
  });

  it('should reach far circles in less travel than one threshold per step', () => {
    // 3 circles now costs 92 + 2*50 = 192px, versus 3*92 = 276px before.
    const steps = farSwipeSteps(192, 92, 50);

    expect(steps).toBe(3);
  });

  it('should treat a non-positive band as a single step', () => {
    const steps = farSwipeSteps(200, 92, 0);

    expect(steps).toBe(1);
  });
});

describe('farSwipeTargets', () => {
  const keys = ['inner', 'close', 'friends', 'acquaintances', 'network'];

  it('should list outward circles (closest-first) as right targets and inward circles as left targets', () => {
    const { rightTargets, leftTargets } = farSwipeTargets(keys, 'friends');

    expect(rightTargets).toEqual(['acquaintances', 'network']);
    expect(leftTargets).toEqual(['close', 'inner']);
  });

  it('should have no right targets in the outermost circle', () => {
    const { rightTargets, leftTargets } = farSwipeTargets(keys, 'network');

    expect(rightTargets).toEqual([]);
    expect(leftTargets).toEqual(['acquaintances', 'friends', 'close', 'inner']);
  });

  it('should have no left targets in the innermost circle', () => {
    const { rightTargets, leftTargets } = farSwipeTargets(keys, 'inner');

    expect(leftTargets).toEqual([]);
    expect(rightTargets).toEqual(['close', 'friends', 'acquaintances', 'network']);
  });

  it('should return empty sides when the source key is absent', () => {
    const { rightTargets, leftTargets } = farSwipeTargets(keys, 'missing');

    expect(rightTargets).toEqual([]);
    expect(leftTargets).toEqual([]);
  });
});

describe('circleRank', () => {
  it('should rank keys by their position in the ordered list', () => {
    const rank = circleRank(['inner', 'close', 'friends']);

    expect(rank).toEqual({ inner: 0, close: 1, friends: 2 });
  });
});

describe('setRingOrder', () => {
  it('should apply an arbitrary new ring order (not just adjacent swaps)', () => {
    const keys = orderedKeys(
      setRingOrder(BUILTIN_CIRCLES, ['acquaintances', 'inner', 'friends', 'close']),
    );

    expect(keys).toEqual(['acquaintances', 'inner', 'friends', 'close', 'network']);
  });

  it('should keep the terminal circle pinned last even if named in the order', () => {
    const keys = orderedKeys(
      setRingOrder(BUILTIN_CIRCLES, ['network', 'friends', 'inner', 'close', 'acquaintances']),
    );

    expect(keys[keys.length - 1]).toBe('network');
    expect(keys).toEqual(['friends', 'inner', 'close', 'acquaintances', 'network']);
  });

  it('should append rings missing from a partial order in their current order', () => {
    const keys = orderedKeys(setRingOrder(BUILTIN_CIRCLES, ['friends']));

    expect(keys).toEqual(['friends', 'inner', 'close', 'acquaintances', 'network']);
  });

  it('should ignore unknown keys', () => {
    const keys = orderedKeys(
      setRingOrder(BUILTIN_CIRCLES, ['nope', 'close', 'inner', 'friends', 'acquaintances']),
    );

    expect(keys).toEqual(['close', 'inner', 'friends', 'acquaintances', 'network']);
  });

  it('should return dense sequential positions', () => {
    const next = setRingOrder(BUILTIN_CIRCLES, ['close', 'inner', 'acquaintances', 'friends']);

    expect(next.map((d) => d.position)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('insertCircle / resequence', () => {
  it('should insert innermost when afterKey is null and re-sequence positions', () => {
    const next = insertCircle(BUILTIN_CIRCLES, custom({ key: 'vip', label: 'VIP' }), null);
    const keys = next.map((d) => d.key);

    expect(keys).toEqual(['vip', 'inner', 'close', 'friends', 'acquaintances', 'network']);
    expect(next.map((d) => d.position)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('should insert after a named circle and keep the terminal circle last', () => {
    const next = insertCircle(BUILTIN_CIRCLES, custom({ key: 'work', label: 'Work' }), 'close');
    const keys = next.map((d) => d.key);

    expect(keys).toEqual(['inner', 'close', 'work', 'friends', 'acquaintances', 'network']);
    expect(next[next.length - 1]!.key).toBe('network');
  });

  it('should densely re-sequence positions', () => {
    const defs = [
      custom({ key: 'a', position: 10 }),
      custom({ key: 'b', position: 20 }),
      custom({ key: 'net', position: 30, isTerminal: true }),
    ];

    const positions = resequence(defs).map((d) => d.position);

    expect(positions).toEqual([0, 1, 2]);
  });
});

describe('deriveTint', () => {
  it('should lighten a color toward white', () => {
    const tint = deriveTint('#000000', 0.5);

    expect(tint).toBe('#808080');
  });

  it('should return the input when it cannot be parsed', () => {
    const tint = deriveTint('not-a-color');

    expect(tint).toBe('not-a-color');
  });
});

describe('mixHex', () => {
  it('should return an opaque hex halfway between two colors', () => {
    const mid = mixHex('#000000', '#ffffff', 0.5);

    expect(mid).toBe('#808080');
  });

  it('should return the base at weight 0 and the over color at weight 1', () => {
    const atBase = mixHex('#123456', '#ffffff', 0);
    const atOver = mixHex('#123456', '#ffffff', 1);

    expect(atBase).toBe('#123456');
    expect(atOver).toBe('#ffffff');
  });

  it('should never emit an rgba/alpha channel (always solid)', () => {
    const solid = mixHex('#ffffff', '#e23b3b', 0.35);

    expect(solid.startsWith('#')).toBe(true);
    expect(solid).toHaveLength(7);
  });

  it('should fall back to the over color when an input cannot be parsed', () => {
    const result = mixHex('nope', '#e23b3b', 0.5);

    expect(result).toBe('#e23b3b');
  });
});

describe('overdueCardTint', () => {
  it('should bake a SOLID (opaque hex) tint, not a translucent wash', () => {
    const light = overdueCardTint('#e23b3b', '#ffffff', false);
    const dark = overdueCardTint('#e23b3b', '#171b22', true);

    expect(light.startsWith('#')).toBe(true);
    expect(light).toHaveLength(7);
    expect(dark.startsWith('#')).toBe(true);
    expect(dark).toHaveLength(7);
  });

  it('should blend a third of the way over the light surface (readable dark ink)', () => {
    const tint = overdueCardTint('#e23b3b', '#ffffff', false);

    expect(tint).toBe(mixHex('#ffffff', '#e23b3b', 0.35));
  });

  it('should stay darker than the raw ring color in dark mode (readable light text)', () => {
    const tint = overdueCardTint('#e23b3b', '#171b22', true);

    expect(tint).toBe(mixHex('#171b22', '#e23b3b', 0.34));
  });
});
