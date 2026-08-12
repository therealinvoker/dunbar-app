/// <reference types="jest" />

// Importing the scheduler pulls in the data layer (init → circles → db), which
// would open native SQLite under Jest. Stub it to the no-db shape (same pattern as
// the other lib tests) so this stays a pure unit test of the throttle predicate.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The scheduler module runs `TaskManager.defineTask` + touches the notifications
// APIs at import time, so stub the three expo native modules to keep this a pure
// unit test of the throttle predicate (no native bindings under Jest).
jest.mock('expo-notifications', () => ({
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => 'id'),
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));
jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
  isTaskRegisteredAsync: jest.fn(async () => false),
  registerTaskAsync: jest.fn(async () => undefined),
  unregisterTaskAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-background-task', () => ({
  getStatusAsync: jest.fn(async () => 1),
  registerTaskAsync: jest.fn(async () => undefined),
  unregisterTaskAsync: jest.fn(async () => undefined),
  BackgroundTaskStatus: { Restricted: 0, Available: 1 },
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));

import { BIRTHDAY_PRIME_THROTTLE_MS, shouldPrimeBirthdays } from './birthday-notifications';

describe('shouldPrimeBirthdays (cold-start prime throttle)', () => {
  const now = 1_000_000_000_000;

  it('should prime on the first run (no cursor persisted yet)', () => {
    expect(shouldPrimeBirthdays(undefined, now)).toBe(true);
  });

  it('should prime when the persisted cursor is unparseable (NaN)', () => {
    expect(shouldPrimeBirthdays(Number.NaN, now)).toBe(true);
  });

  it('should SKIP a rapid second run within the throttle window', () => {
    const justRan = now - 1000;
    expect(shouldPrimeBirthdays(justRan, now)).toBe(false);
  });

  it('should still SKIP just before the window elapses', () => {
    const almost = now - (BIRTHDAY_PRIME_THROTTLE_MS - 1);
    expect(shouldPrimeBirthdays(almost, now)).toBe(false);
  });

  it('should prime again once the window has fully elapsed (>=)', () => {
    const exactly = now - BIRTHDAY_PRIME_THROTTLE_MS;
    const wellPast = now - BIRTHDAY_PRIME_THROTTLE_MS * 2;
    expect(shouldPrimeBirthdays(exactly, now)).toBe(true);
    expect(shouldPrimeBirthdays(wellPast, now)).toBe(true);
  });

  it('should honour a custom throttle window', () => {
    const tenMinutes = 10 * 60 * 1000;
    expect(shouldPrimeBirthdays(now - tenMinutes + 1, now, tenMinutes)).toBe(false);
    expect(shouldPrimeBirthdays(now - tenMinutes, now, tenMinutes)).toBe(true);
  });
});
