/// <reference types="jest" />
import {
  buildTourSteps,
  circleTourPageIndex,
  nextTourIndex,
  shouldRunCirclesTour,
} from './circles-tour';

const FULL_ORDER = ['inner', 'close', 'friends', 'acquaintances', 'network'];

describe('shouldRunCirclesTour', () => {
  it('should run once onboarding is complete and the flag is unset', () => {
    const run = shouldRunCirclesTour('1', undefined);

    expect(run).toBe(true);
  });

  it('should run while the flag is explicitly cleared for a replay', () => {
    const run = shouldRunCirclesTour('1', '0');

    expect(run).toBe(true);
  });

  it('should not run before onboarding is complete', () => {
    const run = shouldRunCirclesTour(undefined, undefined);

    expect(run).toBe(false);
  });

  it('should not run once the completion flag is set', () => {
    const run = shouldRunCirclesTour('1', '1');

    expect(run).toBe(false);
  });
});

describe('circleTourPageIndex', () => {
  it('should locate a circle page by key', () => {
    const inner = circleTourPageIndex(FULL_ORDER, 'inner');
    const network = circleTourPageIndex(FULL_ORDER, 'network');

    expect(inner).toBe(0);
    expect(network).toBe(4);
  });

  it('should shift indices when the intake circle is pinned first', () => {
    const order = ['new', ...FULL_ORDER];

    const inner = circleTourPageIndex(order, 'inner');

    expect(inner).toBe(1);
  });

  it('should return -1 for a circle that is not a visible page', () => {
    const missing = circleTourPageIndex(FULL_ORDER, 'new');

    expect(missing).toBe(-1);
  });
});

describe('buildTourSteps', () => {
  it('should auto-tour the rings, hand off the final swipe, then demo/practice on the terminal page', () => {
    const steps = buildTourSteps(FULL_ORDER);

    expect(steps).toEqual([
      { kind: 'auto', key: 'inner' },
      { kind: 'auto', key: 'close' },
      { kind: 'auto', key: 'friends' },
      { kind: 'auto', key: 'acquaintances' },
      { kind: 'await-page', key: 'network' },
      { kind: 'demo', key: 'network' },
      { kind: 'practice', key: 'network' },
      { kind: 'wrapup' },
    ]);
  });

  it('should skip the transient intake circle as an auto stop but keep the rings', () => {
    const steps = buildTourSteps(['new', ...FULL_ORDER]);
    const autoKeys = steps.filter((s) => s.kind === 'auto').map((s) => (s.kind === 'auto' ? s.key : ''));

    expect(autoKeys).toEqual(['inner', 'close', 'friends', 'acquaintances']);
    expect(steps.some((s) => s.kind === 'auto' && s.key === 'new')).toBe(false);
  });

  it('should target the terminal (last) page for demo and practice', () => {
    const steps = buildTourSteps(FULL_ORDER);
    const demo = steps.find((s) => s.kind === 'demo');
    const practice = steps.find((s) => s.kind === 'practice');

    expect(demo).toEqual({ kind: 'demo', key: 'network' });
    expect(practice).toEqual({ kind: 'practice', key: 'network' });
  });

  it('should degrade to demo/practice/wrapup with no auto stops or manual swipe on a single page', () => {
    const steps = buildTourSteps(['network']);

    expect(steps).toEqual([
      { kind: 'demo', key: 'network' },
      { kind: 'practice', key: 'network' },
      { kind: 'wrapup' },
    ]);
  });

  it('should return only the wrap-up for an empty order', () => {
    const steps = buildTourSteps([]);

    expect(steps).toEqual([{ kind: 'wrapup' }]);
  });
});

describe('nextTourIndex', () => {
  it('should advance to the next step', () => {
    const next = nextTourIndex(0, 4);

    expect(next).toBe(1);
  });

  it('should clamp at the final step', () => {
    const next = nextTourIndex(3, 4);

    expect(next).toBe(3);
  });

  it('should stay at zero for an empty sequence', () => {
    const next = nextTourIndex(0, 0);

    expect(next).toBe(0);
  });
});
