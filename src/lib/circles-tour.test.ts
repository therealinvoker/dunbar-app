/// <reference types="jest" />
import {
  buildClosingTourSteps,
  buildTourSteps,
  circleTourPageIndex,
  nextTourIndex,
  SETTINGS_TOUR_STEPS,
  shouldRunCirclesDragDemo,
  shouldRunCirclesTour,
  stepShowsSwipeHint,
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

describe('shouldRunCirclesDragDemo', () => {
  it('should arm once onboarding is complete and the seen flag is unset', () => {
    const run = shouldRunCirclesDragDemo('1', undefined);

    expect(run).toBe(true);
  });

  it('should re-arm while the seen flag is explicitly cleared for a replay', () => {
    const run = shouldRunCirclesDragDemo('1', '0');

    expect(run).toBe(true);
  });

  it('should not arm before onboarding is complete', () => {
    const run = shouldRunCirclesDragDemo(undefined, undefined);

    expect(run).toBe(false);
  });

  it('should not arm again once the seen flag is set', () => {
    const run = shouldRunCirclesDragDemo('1', '1');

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
      { kind: 'handoff' },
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

  it('should degrade to demo/practice/handoff with no auto stops or manual swipe on a single page', () => {
    const steps = buildTourSteps(['network']);

    expect(steps).toEqual([
      { kind: 'demo', key: 'network' },
      { kind: 'practice', key: 'network' },
      { kind: 'handoff' },
    ]);
  });

  it('should return only the handoff for an empty order', () => {
    const steps = buildTourSteps([]);

    expect(steps).toEqual([{ kind: 'handoff' }]);
  });
});

describe('buildClosingTourSteps', () => {
  it('should return a single closing step framing the Inner ring', () => {
    const steps = buildClosingTourSteps(FULL_ORDER);

    expect(steps).toEqual([{ kind: 'closing', key: 'inner' }]);
  });

  it('should locate Inner by key regardless of the transient intake page', () => {
    const steps = buildClosingTourSteps(['new', ...FULL_ORDER]);

    expect(steps).toEqual([{ kind: 'closing', key: 'inner' }]);
  });

  it('should fall back to the first visible page when Inner is not present', () => {
    const steps = buildClosingTourSteps(['close', 'friends', 'network']);

    expect(steps).toEqual([{ kind: 'closing', key: 'close' }]);
  });

  it('should still produce a closing step for an empty order', () => {
    const steps = buildClosingTourSteps([]);

    expect(steps).toEqual([{ kind: 'closing', key: 'inner' }]);
  });
});

describe('stepShowsSwipeHint', () => {
  it('should show the fingerprint hint only on the manual-swipe step', () => {
    const awaitHint = stepShowsSwipeHint({ kind: 'await-page', key: 'network' });
    const demoHint = stepShowsSwipeHint({ kind: 'demo', key: 'network' });
    const autoHint = stepShowsSwipeHint({ kind: 'auto', key: 'inner' });
    const closingHint = stepShowsSwipeHint({ kind: 'closing', key: 'inner' });

    expect(awaitHint).toBe(true);
    expect(demoHint).toBe(false);
    expect(autoHint).toBe(false);
    expect(closingHint).toBe(false);
  });

  it('should be false for an undefined step', () => {
    const hint = stepShowsSwipeHint(undefined);

    expect(hint).toBe(false);
  });
});

describe('SETTINGS_TOUR_STEPS', () => {
  it('should open with the intro (no anchor) folding in the wrap-up messaging', () => {
    const intro = SETTINGS_TOUR_STEPS[0];

    expect(intro.key).toBe('intro');
    expect(intro.anchor).toBeNull();
    expect(intro.body).toMatch(/sorted your people/i);
  });

  it('should walk every settings row in top-to-bottom order', () => {
    const keys = SETTINGS_TOUR_STEPS.map((s) => s.key);

    expect(keys).toEqual([
      'intro',
      'invite',
      'connections',
      'cleanup',
      'manage',
      'rhythm',
      'rhythm-nudge',
      'appearance',
      'privacy',
      'backup',
      'export',
      'replay',
      'request',
    ]);
  });

  it('should not include the removed "Review your circles" row', () => {
    const hasReview = SETTINGS_TOUR_STEPS.some(
      (s) => s.key === 'review' || /review your circles/i.test(s.title),
    );

    expect(hasReview).toBe(false);
  });

  it('should give every non-intro step a one-line description and a known anchor', () => {
    const anchors = new Set(['invite', 'data', 'circles', 'rhythm', 'appearance', 'privacy', 'support']);
    const nonIntro = SETTINGS_TOUR_STEPS.filter((s) => s.key !== 'intro');

    const allDescribed = nonIntro.every((s) => s.body.trim().length > 0);
    const allAnchored = nonIntro.every((s) => s.anchor !== null && anchors.has(s.anchor));

    expect(allDescribed).toBe(true);
    expect(allAnchored).toBe(true);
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
