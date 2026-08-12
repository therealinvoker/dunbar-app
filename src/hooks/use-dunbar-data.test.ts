/// <reference types="jest" />
/**
 * What a store bump is allowed to cost the screens watching it.
 *
 * Every `useDbValue` in the mounted tree re-runs on every bump, so the two cheapest wins in the whole
 * cascade live here: don't redo work whose input is unchanged, and don't re-render for a "loading" that
 * isn't. Both were paid on every circle pick.
 *
 * `groupMeetupsMemoized` is the second half of the calendar fix — the repository's read-set gate makes
 * `listCalendarMeetups` hand back the SAME array when nothing changed, and this turns that identity into
 * a skipped regrouping (`buildMeetups` locale-collates the titles, descriptions and attendees of every
 * meet-up) and a stable `Meetup[]` for the map memos below it.
 *
 * The `loading` tests pin the distinction the flag actually means. A version bump refreshes the subject
 * already on screen, with its value kept throughout; a dep change asks about a different subject, which
 * genuinely has no answer yet. Only the second is "loading".
 */

import { createElement } from 'react';
import { InteractionManager } from 'react-native';
import { act, create } from 'react-test-renderer';

import type { MeetupTouchpoint } from '@/lib/where-timeline';

const mockListCalendarMeetups = jest.fn<Promise<MeetupTouchpoint[]>, []>();
const mockGetPerson = jest.fn();

// The module pulls dozens of loaders off the repository; only these two are exercised, so hand back an
// auto-stubbed resolver for everything else rather than enumerating the surface.
jest.mock('@/data/repository', () => {
  const stubs = new Map<string, unknown>([
    ['listCalendarMeetups', (...a: unknown[]) => mockListCalendarMeetups(...(a as []))],
    ['getPerson', (...a: unknown[]) => mockGetPerson(...a)],
  ]);
  return new Proxy(
    { __esModule: true },
    {
      get(target: Record<string, unknown>, prop: string) {
        if (prop in target) return target[prop];
        if (!stubs.has(prop)) stubs.set(prop, jest.fn().mockResolvedValue(undefined));
        return stubs.get(prop);
      },
    },
  );
});

// The hook module reaches the real SQLite connection through its sibling imports; stub the handle so
// the suite runs on the JS host.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockStore = { version: 0, listeners: new Set<() => void>() };
jest.mock('@/data/store', () => ({
  getVersion: () => mockStore.version,
  subscribe: (listener: () => void) => {
    mockStore.listeners.add(listener);
    return () => mockStore.listeners.delete(listener);
  },
}));

import { useCalendarMeetups, usePersonStatus, __resetMeetupGroupingForTest } from './use-dunbar-data';

/** Model a write landing: the store's version advances and every subscriber re-reads. */
function bump(): void {
  act(() => {
    mockStore.version += 1;
    mockStore.listeners.forEach((l) => l());
  });
}

function touchpoint(location: string, name: string): MeetupTouchpoint {
  return {
    occurredAt: 1_700_000_000_000,
    location,
    title: 'Coffee',
    description: null,
    person: { id: `p_${name}`, name, initials: name.slice(0, 1) },
  };
}

/** Render a hook in a throwaway host and capture its latest return, plus how often it rendered. */
function renderHook<T>(run: () => T): { current: T; renders: number } {
  const out = { current: undefined as T, renders: 0 };
  function Harness() {
    out.current = run();
    out.renders += 1;
    return null;
  }
  act(() => {
    create(createElement(Harness));
  });
  return out;
}

let interactions: jest.SpyInstance;

beforeEach(() => {
  mockStore.version = 0;
  mockStore.listeners.clear();
  __resetMeetupGroupingForTest();
  mockListCalendarMeetups.mockReset();
  mockGetPerson.mockReset();
  // Run the deferred loads inline so a bump's effects settle inside `act`.
  interactions = jest
    .spyOn(InteractionManager, 'runAfterInteractions')
    .mockImplementation((task) => {
      if (typeof task === 'function') task();
      return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
    });
});

afterEach(() => {
  interactions.mockRestore();
});

describe('useCalendarMeetups', () => {
  it('should reuse the previous grouping when the loader hands back the same touchpoints', async () => {
    // Arrange: the gated loader returns one stable array, exactly as it does when nothing it reads changed.
    const rows = [touchpoint('Cafe Medina', 'Ada')];
    mockListCalendarMeetups.mockResolvedValue(rows);
    const hook = renderHook(() => useCalendarMeetups());
    await act(async () => undefined);
    const first = hook.current;
    expect(first).toHaveLength(1);

    // Act: an unrelated bump — a circle move — re-runs the loader, which returns that same array.
    bump();
    await act(async () => undefined);

    // Assert: same grouping object, so the regrouping was skipped and every memo below it holds.
    expect(mockListCalendarMeetups).toHaveBeenCalledTimes(2);
    expect(hook.current).toBe(first);
  });

  it('should regroup when the loader hands back a genuinely different list', async () => {
    // Arrange
    mockListCalendarMeetups.mockResolvedValue([touchpoint('Cafe Medina', 'Ada')]);
    const hook = renderHook(() => useCalendarMeetups());
    await act(async () => undefined);
    const first = hook.current;

    // Act: a real calendar change — the gate misses, the loader returns a NEW array.
    mockListCalendarMeetups.mockResolvedValue([
      touchpoint('Cafe Medina', 'Ada'),
      touchpoint('Nemesis Coffee', 'Grace'),
    ]);
    bump();
    await act(async () => undefined);

    // Assert
    expect(hook.current).not.toBe(first);
    expect(hook.current).toHaveLength(2);
  });
});

describe('the loading flag on a reactive read', () => {
  it('should stay settled across a version bump, since the value on screen never went away', async () => {
    // Arrange: one resolved person.
    mockGetPerson.mockResolvedValue({ id: 'p1', name: 'Ada' });
    const hook = renderHook(() => usePersonStatus('p1'));
    await act(async () => undefined);
    expect(hook.current.loading).toBe(false);

    // Act: an unrelated bump re-reads the same person.
    const loadingSeen: boolean[] = [];
    bump();
    loadingSeen.push(hook.current.loading);
    await act(async () => undefined);

    // Assert: never flipped back to loading, so no spinner flash and no extra render pair per bump.
    expect(loadingSeen).toEqual([false]);
    expect(hook.current.loading).toBe(false);
    expect(hook.current.value).toEqual({ id: 'p1', name: 'Ada' });
  });

  it('should re-arm for a different subject, where "not yet known" is not "known to be missing"', async () => {
    // Arrange
    mockGetPerson.mockResolvedValue({ id: 'p1', name: 'Ada' });
    let id = 'p1';
    const hook = renderHook(() => usePersonStatus(id));
    await act(async () => undefined);
    expect(hook.current.loading).toBe(false);

    // Act: navigate to someone else. Until that read resolves, the screen must not claim "not found".
    mockGetPerson.mockImplementation(() => new Promise(() => undefined));
    act(() => {
      id = 'p2';
      mockStore.version += 1;
      mockStore.listeners.forEach((l) => l());
    });

    // Assert
    expect(hook.current.loading).toBe(true);
  });
});
