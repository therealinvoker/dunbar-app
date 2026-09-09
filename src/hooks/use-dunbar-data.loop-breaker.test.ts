/// <reference types="jest" />
/**
 * The production crash guard for a write → bumpVersion → reload → apply → write feedback loop.
 *
 * A consumer that writes to the DB in response to a value it read here re-triggers every mounted
 * `useDbValue` on the resulting bump; because a single bump fans out to ALL of them, React's global
 * nested-update counter reaches its hard limit (50) after only a handful of bumps and throws
 * "Maximum update depth exceeded" from the `setValue` inside the loader's `.then` — the exact crash
 * seen in production (`use-dunbar-data.ts` `trackLoad.then$argument_0`).
 *
 * The guard counts value APPLIES globally and resets them on a MACROTASK. A genuine reactive burst
 * yields to the event loop between renders, so the reset fires and the count stays tiny; a runaway is
 * microtask-bound and starves macrotasks, so the count climbs and — above the limit — we STOP applying
 * (starving the loop) and report ONCE, naming the loader. These tests pin that contract with fake
 * timers standing in for the "did the event loop breathe?" signal the real guard keys on.
 */

import { createElement } from 'react';
import { InteractionManager } from 'react-native';
import { act, create } from 'react-test-renderer';

// The reporter is exercised through the seam, so nothing here needs the Sentry SDK.
jest.mock('@/lib/diagnostics', () => ({ reportError: jest.fn() }));

const mockListPeople = jest.fn<Promise<unknown[]>, []>();

jest.mock('@/data/repository', () => {
  const stubs = new Map<string, unknown>([['listPeople', (...a: unknown[]) => mockListPeople(...(a as []))]]);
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

const mockStore = { version: 0, listeners: new Set<() => void>(), writerStack: null as string | null };
jest.mock('@/data/store', () => ({
  getVersion: () => mockStore.version,
  subscribe: (listener: () => void) => {
    mockStore.listeners.add(listener);
    return () => mockStore.listeners.delete(listener);
  },
  takeRunawayWriterStack: () => {
    const s = mockStore.writerStack;
    mockStore.writerStack = null;
    return s;
  },
}));

import {
  usePeople,
  __buildDbValueRunawayError,
  __setDbValueRunawayReporter,
  __resetDbValueRunawayBreaker,
} from './use-dunbar-data';

const reporter = jest.fn<void, [string, number]>();

/** Model a write landing: the store's version advances and every subscriber re-reads. */
function bump(): void {
  act(() => {
    mockStore.version += 1;
    mockStore.listeners.forEach((l) => l());
  });
}

/** Render a hook in a throwaway host and capture its latest return. */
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
  jest.useFakeTimers();
  mockStore.version = 0;
  mockStore.listeners.clear();
  mockListPeople.mockReset();
  mockListPeople.mockResolvedValue([]);
  reporter.mockReset();
  __resetDbValueRunawayBreaker();
  __setDbValueRunawayReporter(reporter);
  // Run the deferred loads inline so a bump's effects settle inside `act`.
  interactions = jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task) => {
    if (typeof task === 'function') task();
    return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
  });
});

afterEach(() => {
  interactions.mockRestore();
  __resetDbValueRunawayBreaker();
  __setDbValueRunawayReporter(() => undefined);
  jest.useRealTimers();
});

/** Drive N bumps WITHOUT letting the macrotask reset fire — i.e. a microtask-bound runaway. */
async function bumpBurst(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    bump();
    // Flush the loader's promise microtask so `setValue`/the guard runs, but never advance timers,
    // so the scheduled `setTimeout(reset, 0)` stays pending exactly as it would during a real loop.
    await act(async () => undefined);
  }
}

describe('the useDbValue loop-breaker', () => {
  it('stops applying and reports once when applies exceed the limit in one macrotask window', async () => {
    const hook = renderHook(() => usePeople());
    await act(async () => undefined);

    // A microtask-bound runaway: 60 bumps with no event-loop breather between them.
    await bumpBurst(60);

    // Reported exactly once, naming a loader and a count past the limit.
    expect(reporter).toHaveBeenCalledTimes(1);
    expect(typeof reporter.mock.calls[0][0]).toBe('string');
    expect(reporter.mock.calls[0][1]).toBeGreaterThan(40);

    // The hook survived (never threw) and still holds a value.
    expect(hook.current).toEqual([]);
  });

  it('never trips under normal load, where the event loop breathes between bumps', async () => {
    renderHook(() => usePeople());
    await act(async () => undefined);

    // Each bump is followed by the macrotask reset firing — the signal a real reactive burst gives.
    for (let i = 0; i < 60; i += 1) {
      bump();
      await act(async () => undefined);
      act(() => {
        jest.runOnlyPendingTimers();
      });
    }

    expect(reporter).not.toHaveBeenCalled();
  });

  it('self-heals: after the macrotask reset, a later burst can trip again', async () => {
    renderHook(() => usePeople());
    await act(async () => undefined);

    await bumpBurst(60);
    expect(reporter).toHaveBeenCalledTimes(1);

    // The event loop finally breathes: the reset drains the count.
    act(() => {
      jest.runOnlyPendingTimers();
    });
    // Reporter throttles subsequent reports; clear the throttle so this asserts the COUNT reset only.
    __resetDbValueRunawayBreaker();
    __setDbValueRunawayReporter(reporter);
    reporter.mockClear();

    await bumpBurst(60);
    expect(reporter).toHaveBeenCalledTimes(1);
  });
});

describe('__buildDbValueRunawayError (writer-stack re-homing)', () => {
  it('re-homes the report onto the writer stack captured at the bump site', () => {
    const writerStack = [
      'Error: version bump feedback loop (writer stack)',
      '    at setCircleQuiet (src/data/repository.ts:4200:5)',
      '    at SomeScreen.useEffect (src/app/(tabs)/circles.tsx:88:7)',
    ].join('\n');

    const err = __buildDbValueRunawayError('t0', 41, writerStack);

    // Title stays the descriptive runaway message; frames are the WRITER's, so Sentry groups by the
    // code that actually wrote — not this reporting shim or the arbitrary loader that crossed the limit.
    expect(err.message).toContain('applied 41x');
    expect(err.stack).toContain('src/data/repository.ts');
    expect(err.stack).toContain('circles.tsx');
    // The captured stack's own "Error: …" header line is dropped so it doesn't double up under ours.
    expect(err.stack).not.toContain('version bump feedback loop');
  });

  it('leaves the natural stack when no writer stack was captured', () => {
    const err = __buildDbValueRunawayError('t0', 41, null);
    expect(err.message).toContain('applied 41x');
    // Its own stack points at this module — acceptable fallback when the loop was too slow to capture.
    expect(typeof err.stack).toBe('string');
  });
});
