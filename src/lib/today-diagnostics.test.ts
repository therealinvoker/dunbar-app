/// <reference types="jest" />
import type { Person } from '@/data/types';

import { computePeopleDiagnostics } from './today-diagnostics';

function person(overrides: Partial<Person>): Person {
  return {
    id: Math.random().toString(36).slice(2),
    name: 'Test',
    initials: 'T',
    circle: 'friends',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    lastContactDays: 0,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...overrides,
  };
}

describe('computePeopleDiagnostics', () => {
  it('should total people and break them down by circle', () => {
    const people = [
      person({ circle: 'close' }),
      person({ circle: 'friends' }),
      person({ circle: 'friends' }),
      person({ circle: 'network', intervalDays: 0 }),
    ];

    const result = computePeopleDiagnostics(people);

    expect(result.total).toBe(4);
    expect(result.byCircle).toEqual({ close: 1, friends: 2, network: 1 });
    expect(result.network).toBe(1);
  });

  it('should count people with a real cadence (interval > 0)', () => {
    const people = [
      person({ circle: 'friends', intervalDays: 90 }),
      person({ circle: 'network', intervalDays: 0 }),
      person({ circle: 'new', intervalDays: 0 }),
    ];

    const result = computePeopleDiagnostics(people);

    expect(result.withRealCadence).toBe(1);
  });

  it('should count signal-blend candidates (high-signal "Never" people, excluding intake)', () => {
    const people = [
      person({ circle: 'network', intervalDays: 0, score: 80 }),
      person({ circle: 'network', intervalDays: 0, score: 10 }),
      person({ circle: 'new', intervalDays: 0, score: 90 }),
    ];

    const result = computePeopleDiagnostics(people);

    expect(result.signalBlend).toBe(1);
    expect(result.intakeNew).toBe(1);
  });

  it('should count people at or above the nudge threshold', () => {
    const people = [
      person({ intervalDays: 10, lastContactDays: 20 }),
      person({ intervalDays: 10, lastContactDays: 1 }),
    ];

    const result = computePeopleDiagnostics(people);

    expect(result.aboveNudgeThreshold).toBe(1);
  });

  it('should return zeroes for an empty book', () => {
    const result = computePeopleDiagnostics([]);

    expect(result.total).toBe(0);
    expect(result.byCircle).toEqual({});
    expect(result.aboveNudgeThreshold).toBe(0);
    expect(result.perCircle).toEqual([]);
  });
});

describe('computePeopleDiagnostics perCircle', () => {
  it('should count a placeholder-anchored person as due phase-aware but NOT due for selection', () => {
    // Displayed (phase-aware, clamped) progress is 0.9 (>= 0.85), but the
    // phase-LESS progress selection sees is 80/100 = 0.8 (< 0.85). This is the
    // exact smoothing-dropped-before-selection discrepancy we're hunting.
    const people = [
      person({
        circle: 'friends',
        intervalDays: 100,
        lastContactDays: 80,
        rhythmProgress: 0.9,
        hasRealContact: false,
      }),
    ];

    const result = computePeopleDiagnostics(people);
    const friends = result.perCircle.find((b) => b.circle === 'friends')!;

    expect(friends.duePhaseAware).toBe(1);
    expect(friends.dueSelection).toBe(0);
    expect(friends.placeholder).toBe(1);
    expect(friends.realDated).toBe(0);
  });

  it('should count real-dated vs placeholder people and the days spread', () => {
    const people = [
      person({ circle: 'close', lastContactDays: 10, hasRealContact: true }),
      person({ circle: 'close', lastContactDays: 30, hasRealContact: true }),
      person({ circle: 'close', lastContactDays: 50, hasRealContact: false }),
    ];

    const result = computePeopleDiagnostics(people);
    const close = result.perCircle.find((b) => b.circle === 'close')!;

    expect(close.count).toBe(3);
    expect(close.realDated).toBe(2);
    expect(close.placeholder).toBe(1);
    expect(close.minDays).toBe(10);
    expect(close.medianDays).toBe(30);
    expect(close.maxDays).toBe(50);
  });

  it('should count approaching people in [APPROACHING_THRESHOLD, NUDGE_THRESHOLD)', () => {
    const people = [
      person({ circle: 'friends', rhythmProgress: 0.6 }),
      person({ circle: 'friends', rhythmProgress: 0.85 }),
      person({ circle: 'friends', rhythmProgress: 0.2 }),
    ];

    const result = computePeopleDiagnostics(people);
    const friends = result.perCircle.find((b) => b.circle === 'friends')!;

    expect(friends.approaching).toBe(1);
    expect(friends.duePhaseAware).toBe(1);
  });

  it('should order circles inner→close→friends→acquaintances→custom→network→new', () => {
    const people = [
      person({ circle: 'new' }),
      person({ circle: 'network', intervalDays: 0 }),
      person({ circle: 'circle_custom', intervalDays: 45 }),
      person({ circle: 'acquaintances' }),
      person({ circle: 'friends' }),
      person({ circle: 'close' }),
      person({ circle: 'inner' }),
    ];

    const result = computePeopleDiagnostics(people);
    const order = result.perCircle.map((b) => b.circle);

    expect(order).toEqual([
      'inner',
      'close',
      'friends',
      'acquaintances',
      'circle_custom',
      'network',
      'new',
    ]);
  });

  it('should list the Network circle with zero due counts by definition (interval 0)', () => {
    const people = [person({ circle: 'network', intervalDays: 0, lastContactDays: 999 })];

    const result = computePeopleDiagnostics(people);
    const network = result.perCircle.find((b) => b.circle === 'network')!;

    expect(network.dueSelection).toBe(0);
    expect(network.duePhaseAware).toBe(0);
  });
});
