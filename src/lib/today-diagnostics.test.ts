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
  });
});
