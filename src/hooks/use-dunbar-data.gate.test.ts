/// <reference types="jest" />
/**
 * The surface-visibility gate: what a store bump is allowed to compute for screens nobody is looking at.
 *
 * `expo-router/js-tabs` keeps a tab mounted once visited, and every `useDbValue` re-runs on every bump —
 * so after a tour of all five tabs, one background write recomputed the Insights stats, the Settings
 * duplicate scan, the removed-people count, Today's nudges and the Where grouping. The 2026-08-17 device
 * capture measured that as a 2,739ms JS-thread block on a bump where the people list itself folded in 0ms.
 *
 * THE CORRECTNESS BAR IS THE POINT OF THIS FILE. Skipping work is easy; skipping it without ever showing
 * stale or missing data is the hard part, so every claim the gate makes is pinned here:
 *   1. hidden  → the loader does NOT run;
 *   2. shown   → it runs, and the value is the CURRENT one (whatever changed while hidden is picked up);
 *   3. visible → a real data change is still reflected immediately, gate or no gate;
 *   4. nothing missed → coming back does not re-run anything (the tab-flip case: the capture caught 38
 *      tab presses in 93 seconds, and a gate that reloaded on each would be a regression, not a fix);
 *   5. background → nothing runs at all, for gated and ungated loaders alike, and resume reconciles.
 */

import { createElement } from 'react';
import { InteractionManager } from 'react-native';
import { act, create } from 'react-test-renderer';

const mockGetInsights = jest.fn();
const mockCountRemovedPeople = jest.fn();
const mockListPeople = jest.fn();

// The module pulls dozens of loaders off the repository; only these are exercised, so auto-stub the rest
// rather than enumerating the surface (same approach as `use-dunbar-data.test.ts`).
jest.mock('@/data/repository', () => {
  const stubs = new Map<string, unknown>([
    ['getInsights', (...a: unknown[]) => mockGetInsights(...a)],
    ['countRemovedPeople', (...a: unknown[]) => mockCountRemovedPeople(...a)],
    ['listPeople', (...a: unknown[]) => mockListPeople(...a)],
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

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockStore = { version: 0, listeners: new Set<() => void>() };
jest.mock('@/data/store', () => ({
  getVersion: () => mockStore.version,
  subscribe: (listener: () => void) => {
    mockStore.listeners.add(listener);
    return () => mockStore.listeners.delete(listener);
  },
}));

import {
  __resetSurfaceVisibilityForTest,
  __setAppActiveForTest,
  setVisibleSurface,
} from '@/lib/surface-visibility';

import {
  useInsights,
  usePeople,
  usePeopleAddedLocations,
  usePlaceCoords,
  useRemovedPeopleCount,
} from './use-dunbar-data';

/** Model a write landing: the store's version advances and every subscriber re-reads. */
function bump(): void {
  act(() => {
    mockStore.version += 1;
    mockStore.listeners.forEach((l) => l());
  });
}

/** Model the user switching tabs (or a modal opening, for `undefined`). */
function showSurface(surface: Parameters<typeof setVisibleSurface>[0]): void {
  act(() => {
    setVisibleSurface(surface);
  });
}

function renderHook<T>(run: () => T): { current: T } {
  const out = { current: undefined as T };
  function Harness() {
    out.current = run();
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
  __resetSurfaceVisibilityForTest();
  mockGetInsights.mockReset();
  mockCountRemovedPeople.mockReset();
  mockListPeople.mockReset();
  mockListPeople.mockResolvedValue([]);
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
  __resetSurfaceVisibilityForTest();
});

describe('a loader gated to a surface', () => {
  it('should not run while another tab is the visible surface', async () => {
    // Arrange: the user is on Circles with Insights still mounted from an earlier visit — the exact tree
    // the capture was taken on.
    showSurface('circles');
    mockGetInsights.mockResolvedValue({ total: 1 });
    renderHook(() => useInsights());
    await act(async () => undefined);

    // Act: a background write bumps the store (a paired-desktop heartbeat, an info-request poll).
    bump();
    await act(async () => undefined);
    bump();
    await act(async () => undefined);

    // Assert: never ran. Not on mount (Insights is not showing) and not on either bump.
    expect(mockGetInsights).not.toHaveBeenCalled();
  });

  it('should run and hand back the CURRENT value once its surface becomes visible', async () => {
    // Arrange: mounted but hidden, so nothing has been computed.
    showSurface('circles');
    mockGetInsights.mockResolvedValue({ total: 1 });
    const hook = renderHook(() => useInsights());
    await act(async () => undefined);
    expect(mockGetInsights).not.toHaveBeenCalled();

    // Act: data changes while Insights is hidden, THEN the user opens Insights.
    mockGetInsights.mockResolvedValue({ total: 42 });
    bump();
    await act(async () => undefined);
    showSurface('insights');
    await act(async () => undefined);

    // Assert: ran exactly once, against the post-change state — a hidden surface may skip work, never
    // show a stale answer.
    expect(mockGetInsights).toHaveBeenCalledTimes(1);
    expect(hook.current).toEqual({ total: 42 });
  });

  it('should reflect a real data change promptly while its surface is visible', async () => {
    // Arrange: the user is on Insights.
    showSurface('insights');
    mockGetInsights.mockResolvedValue({ total: 1 });
    const hook = renderHook(() => useInsights());
    await act(async () => undefined);
    expect(hook.current).toEqual({ total: 1 });

    // Act: a write lands while they are looking at it.
    mockGetInsights.mockResolvedValue({ total: 2 });
    bump();
    await act(async () => undefined);

    // Assert: the gate is open, so this is exactly the pre-gate behaviour.
    expect(mockGetInsights).toHaveBeenCalledTimes(2);
    expect(hook.current).toEqual({ total: 2 });
  });

  it('should not recompute when returning to a surface that missed nothing', async () => {
    // Arrange: computed once on Insights.
    showSurface('insights');
    mockGetInsights.mockResolvedValue({ total: 7 });
    const hook = renderHook(() => useInsights());
    await act(async () => undefined);
    expect(mockGetInsights).toHaveBeenCalledTimes(1);

    // Act: flip away and back with no write in between — the tab-flipping case.
    showSurface('settings');
    await act(async () => undefined);
    showSurface('insights');
    await act(async () => undefined);

    // Assert: the answer still applies to the current store version, so there is nothing to redo.
    expect(mockGetInsights).toHaveBeenCalledTimes(1);
    expect(hook.current).toEqual({ total: 7 });
  });

  it('should keep the last value on screen while hidden rather than blanking', async () => {
    // Arrange: computed while visible.
    showSurface('settings');
    mockCountRemovedPeople.mockResolvedValue(3);
    const hook = renderHook(() => useRemovedPeopleCount());
    await act(async () => undefined);
    expect(hook.current).toBe(3);

    // Act: leave the tab; bumps land while it is hidden.
    showSurface('circles');
    bump();
    await act(async () => undefined);

    // Assert: still 3 — a gated loader holds its value, it does not reset to the initial one.
    expect(hook.current).toBe(3);
    expect(mockCountRemovedPeople).toHaveBeenCalledTimes(1);
  });

  it('should open the gate when the active surface is unknown, e.g. a modal over the tabs', async () => {
    // Arrange: no host has reported a tab (onboarding, a `/person/[id]` modal, or a bare render in a
    // suite with no navigator). Fail open — the gate can only be wrong by being closed.
    setVisibleSurface(undefined);
    mockGetInsights.mockResolvedValue({ total: 5 });
    const hook = renderHook(() => useInsights());
    await act(async () => undefined);

    // Assert
    expect(mockGetInsights).toHaveBeenCalledTimes(1);
    expect(hook.current).toEqual({ total: 5 });
  });
});

// The Where tab's transition frame is protected by a shell-first gate
// (`app/(tabs)/where.tsx`) and a deferred map mount (`DeferredWhereMap`), and the
// heaviest of its three loaders (`calendarMeetups`) already ran after interactions.
// The other two did not: the 2026-08-19 device capture shows `addedLocations`
// (79–172ms) and `placeCoords` (115–123ms) scanning synchronously in the mount
// effect, on exactly the frame those two gates exist to keep clear. Neither can
// paint anything sooner for it — the markers they feed also wait on
// `calendarMeetups` — so both belong behind `InteractionManager`.
describe("the Where tab's loaders stay off its transition frame", () => {
  /** Hold every deferred task instead of running it, so "did it defer?" is observable. */
  function holdInteractions(): { run: () => void } {
    const pending: (() => void)[] = [];
    interactions.mockImplementation((task: unknown) => {
      if (typeof task === 'function') pending.push(task as () => void);
      return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
    });
    return {
      run: () => {
        act(() => {
          pending.splice(0).forEach((t) => t());
        });
      },
    };
  }

  const cases: [label: string, repositoryFn: string, useHook: () => unknown][] = [
    ['placeCoords', 'listPlaceCoords', () => usePlaceCoords()],
    ['addedLocations', 'listPeopleAddedLocations', () => usePeopleAddedLocations()],
  ];

  it.each(cases)('defers %s off the mount effect', async (_label, repositoryFn, useHook) => {
    const loader = jest.requireMock('@/data/repository')[repositoryFn] as jest.Mock;
    loader.mockClear();
    showSurface('where');
    const settle = holdInteractions();

    renderHook(useHook);
    await act(async () => undefined);

    // Nothing ran on the mount/transition frame …
    expect(loader).not.toHaveBeenCalled();

    settle.run();
    await act(async () => undefined);

    // … and the deferral is a delay, not a skip: it still loads once interactions settle.
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe('the foreground gate, which applies to every loader', () => {
  it('should skip work while backgrounded and reconcile once on resume', async () => {
    // Arrange: an ungated loader (`usePeople` is read by several surfaces, so it carries no surface) on
    // the visible tab.
    showSurface('circles');
    mockListPeople.mockResolvedValue([{ id: 'p1' }]);
    const hook = renderHook(() => usePeople());
    await act(async () => undefined);
    expect(mockListPeople).toHaveBeenCalledTimes(1);

    // Act: the app goes to the background and writes land there (the resume herd's first arrivals).
    act(() => {
      __setAppActiveForTest(false);
    });
    mockListPeople.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    bump();
    await act(async () => undefined);
    bump();
    await act(async () => undefined);
    expect(mockListPeople).toHaveBeenCalledTimes(1);

    // Act: resume.
    act(() => {
      __setAppActiveForTest(true);
    });
    await act(async () => undefined);

    // Assert: ONE reconciliation for everything missed, and it carries the post-change data.
    expect(mockListPeople).toHaveBeenCalledTimes(2);
    expect(hook.current).toEqual([{ id: 'p1' }, { id: 'p2' }]);
  });
});
