/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  __coldStartForTests,
  __resetSyncUnreachableForTests,
  __setUnreachableStoreForTests,
  dismissSyncUnreachable,
  noteSyncUnreachable,
  resetSyncUnreachable,
  retrySyncUnreachable,
  SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY,
  SYNC_UNREACHABLE_MIN_INTERVAL_MS,
  useSyncUnreachable,
  type SyncUnreachableNotice,
} from './use-sync-unreachable';
import { markSyncSuccess, POST_SYNC_GRACE_MS, resetSyncRecencyForTests } from '@/lib/sync-recency';

// A map-backed stand-in for `AsyncStorage` — promise-returning, exactly the shape the module needs.
// Mirrors `makeAsyncStore` in `active-circle-memory.test.ts`: this is how the repo mocks the durable
// KV layer without a running app.
function makeAsyncStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => Promise.resolve(map.get(key) ?? null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key: string) => {
      map.delete(key);
      return Promise.resolve();
    },
    map,
  };
}

let fakeStore: ReturnType<typeof makeAsyncStore>;

// Read the store exactly as the mounted UI does — through the hook — rather than reaching for
// internals: the subscription is the contract that makes a background failure surface on any screen.
// The value is published from a commit-time effect (never during render), so what the test reads is
// what a real subscriber committed.
let seen: SyncUnreachableNotice | null = null;
const Host = () => {
  const notice = useSyncUnreachable();
  useEffect(() => {
    seen = notice;
  }, [notice]);
  return null;
};

let root: ReactTestRenderer | null = null;

function mount(): void {
  act(() => {
    root = create(createElement(Host));
  });
}

/** Let fire-and-forget durable reads/writes settle (the persist + hydrate microtasks). */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** A representative fresh-install instant, well clear of the epoch so subtraction stays positive. */
const T0 = 1_700_000_000_000;

describe('use-sync-unreachable', () => {
  beforeEach(() => {
    seen = null;
    fakeStore = makeAsyncStore();
    __setUnreachableStoreForTests(fakeStore);
    __resetSyncUnreachableForTests();
    // The post-success grace signal is module-scoped; cold-start it so a stale success from another case
    // can't suppress a notice this one expects to raise.
    resetSyncRecencyForTests();
    mount();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    __resetSyncUnreachableForTests();
    resetSyncRecencyForTests();
  });

  it('should raise a notice carrying the retry the UI will run', () => {
    const retry = jest.fn();

    act(() => {
      noteSyncUnreachable(retry, T0);
    });
    seen?.retry();

    expect(seen).not.toBeNull();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('(a) should raise on the FIRST failure of a fresh install and persist the last-shown instant', async () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    await flush();

    expect(seen).not.toBeNull();
    // The durable clock is written so the cap survives a relaunch.
    expect(fakeStore.map.get(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY)).toBe(String(T0));
  });

  it('(b) should NOT raise a second failure less than 15 days later', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    const first = seen;

    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + SYNC_UNREACHABLE_MIN_INTERVAL_MS - 1);
    });

    expect(seen).toBe(first);
  });

  it('(b-cold-start) should keep the cap after a relaunch that wipes memory but preserves the durable clock', async () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    await flush();
    expect(seen).not.toBeNull();

    // A killed-app relaunch destroys every in-memory value, but `AsyncStorage` survives it.
    await act(async () => {
      await __coldStartForTests();
    });
    expect(seen).toBeNull();

    // A failure the very next launch, still inside the window, must stay quiet — the whole point of
    // persisting the clock.
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 60_000);
    });

    expect(seen).toBeNull();
  });

  it('(4/race) should honour the persisted clock even for a note that fires BEFORE hydration finishes', async () => {
    // Seed a recent last-shown, then relaunch WITHOUT awaiting the durable read…
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    await flush();

    let coldStart!: Promise<void>;
    act(() => {
      coldStart = __coldStartForTests();
    });

    // …and fire the mount probe while hydration is still in flight. A naive check against the
    // not-yet-loaded value would raise here; the deferral guard must suppress it instead.
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 60_000);
    });
    expect(seen).toBeNull();

    await act(async () => {
      await coldStart;
    });
    await flush();

    expect(seen).toBeNull();
  });

  it('(c) should raise again once at least 15 days have elapsed', async () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    const first = seen;

    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + SYNC_UNREACHABLE_MIN_INTERVAL_MS);
    });
    await flush();
    const second = seen;

    expect(second).not.toBe(first);
    expect(second?.id).toBeGreaterThan(first?.id ?? 0);
    // The clock advanced to the new raise, so the next 15-day window is measured from here.
    expect(fakeStore.map.get(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY)).toBe(
      String(T0 + SYNC_UNREACHABLE_MIN_INTERVAL_MS),
    );
  });

  it('(d) should SUPPRESS the notice when a sync succeeded within the post-success grace window', () => {
    // Right after a successful pair/converge the Mac is provably present — its single-threaded LAN server
    // is just still finishing the heavy merge, so a probe fired seconds later can time out. A notice in
    // that window would be a FALSE "couldn't reach your Mac", so it is swallowed.
    markSyncSuccess(T0, null);

    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + POST_SYNC_GRACE_MS - 1);
    });

    expect(seen).toBeNull();
  });

  it('should STILL warn a genuine unreachable case with no recent successful sync (do not over-suppress)', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });

    expect(seen).not.toBeNull();
  });

  it('should warn again once the post-success grace has elapsed even though a sync once succeeded', () => {
    markSyncSuccess(T0, null);

    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + POST_SYNC_GRACE_MS);
    });

    expect(seen).not.toBeNull();
  });

  it('(e) should let an EXPLICIT retry re-show inside the window WITHOUT advancing the durable clock', async () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    await flush();
    const first = seen;

    // The user taps "Try again" (arms the one-shot bypass and takes the card down)…
    act(() => {
      retrySyncUnreachable();
    });
    expect(seen).toBeNull();

    // …and the retry pass fails again moments later, well inside the 15-day window. Because it was an
    // explicit user action, it re-shows rather than being swallowed by the cap.
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 5_000);
    });
    await flush();

    expect(seen).not.toBeNull();
    expect(seen?.id).toBeGreaterThan(first?.id ?? 0);
    // The explicit retry must NOT move the clock — it still reads the ORIGINAL raise instant, so the
    // passive cap is neither reset nor defeated by retrying.
    expect(fakeStore.map.get(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY)).toBe(String(T0));
  });

  it('(e/passive-after-retry) should resume STRICT capping on the passive path once the retry bypass is consumed', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });
    act(() => {
      retrySyncUnreachable();
    });
    // First passive note after the tap consumes the one-shot bypass and re-shows…
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 5_000);
    });
    const afterRetry = seen;

    act(() => {
      dismissSyncUnreachable();
    });
    // …but the NEXT automatic probe inside the window is capped again (the bypass was single-use).
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 10_000);
    });

    expect(afterRetry).not.toBeNull();
    expect(seen).toBeNull();
  });

  it('should keep the cap armed when the user merely dismisses, so dismissing cannot become nagging', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });

    act(() => {
      dismissSyncUnreachable();
    });
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 60_000);
    });

    expect(seen).toBeNull();
  });

  it('should take the card down when a pass reaches the Mac but keep the durable 15-day cap', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), T0);
    });

    act(() => {
      resetSyncUnreachable();
    });
    const cleared = seen;

    // Reaching the Mac clears the visible card but must NOT reopen the nag inside the window: a Mac
    // that reappears then vanishes again the same day stays quiet (the user asked for once/15 days).
    act(() => {
      noteSyncUnreachable(jest.fn(), T0 + 60_000);
    });

    expect(cleared).toBeNull();
    expect(seen).toBeNull();
  });
});
