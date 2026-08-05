/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';

import {
  ACTIVE_CIRCLE_STORAGE_KEY,
  fallbackCircleKey,
  readActiveCircle,
  readActiveCircleSync,
  resolveActiveCircle,
  writeActiveCircle,
  writeActiveCircleSync,
} from './active-circle-memory';

const k = (...keys: string[]): CircleKey[] => keys as CircleKey[];

const LIVE = k('new', 'inner', 'close', 'friends', 'network');

/** A stand-in for `window.localStorage` — synchronous, backed by a plain map. */
function makeSyncStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    map,
  };
}

/** A stand-in for `AsyncStorage` — promise-returning, backed by a plain map. */
function makeAsyncStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => Promise.resolve(map.get(key) ?? null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    map,
  };
}

describe('active-circle-memory', () => {
  describe('fallbackCircleKey', () => {
    it('should prefer Inner even when the intake page leads the order', () => {
      const fallback = fallbackCircleKey(LIVE);

      expect(fallback).toBe('inner');
    });

    it('should fall back to the leading live circle when Inner is gone', () => {
      const fallback = fallbackCircleKey(k('close', 'network'));

      expect(fallback).toBe('close');
    });

    it('should return null when there are no live circles', () => {
      const fallback = fallbackCircleKey([]);

      expect(fallback).toBeNull();
    });
  });

  describe('resolveActiveCircle', () => {
    it('should restore a remembered key that still names a live circle', () => {
      const resolved = resolveActiveCircle('friends', LIVE);

      expect(resolved).toEqual({ key: 'friends', restored: true });
    });

    it('should fall back to Inner when nothing is remembered', () => {
      const resolved = resolveActiveCircle(null, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should fall back to Inner for malformed values', () => {
      const empty = resolveActiveCircle('', LIVE);
      const whitespace = resolveActiveCircle('  friends  ', LIVE);
      const nonString = resolveActiveCircle({ key: 'friends' }, LIVE);
      const undefinedValue = resolveActiveCircle(undefined, LIVE);

      expect(empty).toEqual({ key: 'inner', restored: false });
      expect(whitespace).toEqual({ key: 'inner', restored: false });
      expect(nonString).toEqual({ key: 'inner', restored: false });
      expect(undefinedValue).toEqual({ key: 'inner', restored: false });
    });

    it('should fall back to Inner when the remembered circle was deleted or merged away', () => {
      const resolved = resolveActiveCircle('circle_1700000000000_ab12x', LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should reject a tombstoned circle that is absent from the live set', () => {
      const liveAfterDelete = k('inner', 'close', 'network');

      const resolved = resolveActiveCircle('friends', liveAfterDelete);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should validate by key rather than by position, so colliding tombstone positions cannot match', () => {
      const resolvedIndex = resolveActiveCircle('6', LIVE);
      const resolvedOtherIndex = resolveActiveCircle('7', LIVE);

      expect(resolvedIndex).toEqual({ key: 'inner', restored: false });
      expect(resolvedOtherIndex).toEqual({ key: 'inner', restored: false });
    });

    it('should restore a user-created circle key', () => {
      const custom = k('inner', 'circle_1700000000000_ab12x', 'network');

      const resolved = resolveActiveCircle('circle_1700000000000_ab12x', custom);

      expect(resolved).toEqual({ key: 'circle_1700000000000_ab12x', restored: true });
    });

    it('should report a null key when the registry is empty', () => {
      const resolved = resolveActiveCircle('inner', []);

      expect(resolved).toEqual({ key: null, restored: false });
    });
  });

  describe('synchronous store', () => {
    it('should round-trip a write and a read', () => {
      const store = makeSyncStore();

      writeActiveCircleSync(store, 'friends');
      const resolved = readActiveCircleSync(store, LIVE);

      expect(resolved).toEqual({ key: 'friends', restored: true });
    });

    it('should write under the shared storage key', () => {
      const store = makeSyncStore();

      writeActiveCircleSync(store, 'close');
      const written = store.map.get(ACTIVE_CIRCLE_STORAGE_KEY);

      expect(written).toBe('close');
    });

    it('should fall back to Inner when the store has never been written', () => {
      const store = makeSyncStore();

      const resolved = readActiveCircleSync(store, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should fall back to Inner when the store throws on read', () => {
      const store = {
        getItem: () => {
          throw new Error('storage disabled');
        },
        setItem: () => undefined,
      };

      const resolved = readActiveCircleSync(store, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should swallow a write failure', () => {
      const store = {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      };

      const write = () => writeActiveCircleSync(store, 'close');

      expect(write).not.toThrow();
    });

    it('should tolerate an absent store', () => {
      const resolved = readActiveCircleSync(null, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });
  });

  describe('asynchronous store', () => {
    it('should round-trip a write and a read', async () => {
      const store = makeAsyncStore();

      await writeActiveCircle(store, 'friends');
      const resolved = await readActiveCircle(store, LIVE);

      expect(resolved).toEqual({ key: 'friends', restored: true });
    });

    it('should write under the shared storage key', async () => {
      const store = makeAsyncStore();

      await writeActiveCircle(store, 'close');
      const written = store.map.get(ACTIVE_CIRCLE_STORAGE_KEY);

      expect(written).toBe('close');
    });

    it('should fall back to Inner when a remembered circle no longer exists', async () => {
      const store = makeAsyncStore({ [ACTIVE_CIRCLE_STORAGE_KEY]: 'friends' });

      const resolved = await readActiveCircle(store, k('inner', 'close', 'network'));

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should fall back to Inner when the store rejects on read', async () => {
      const store = {
        getItem: () => Promise.reject(new Error('storage unavailable')),
        setItem: () => Promise.resolve(),
      };

      const resolved = await readActiveCircle(store, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });

    it('should swallow a rejected write', async () => {
      const store = {
        getItem: () => Promise.resolve(null),
        setItem: () => Promise.reject(new Error('quota exceeded')),
      };

      const write = writeActiveCircle(store, 'close');

      await expect(write).resolves.toBeUndefined();
    });

    it('should tolerate an absent store', async () => {
      const resolved = await readActiveCircle(null, LIVE);

      expect(resolved).toEqual({ key: 'inner', restored: false });
    });
  });

  describe('cold boot after a post-sync reload', () => {
    it('should restore the remembered ring rather than Inner once every in-memory ref is gone', async () => {
      // The write happens in the pre-reload session…
      const store = makeAsyncStore();
      await writeActiveCircle(store, 'friends');

      // …and `Updates.reloadAsync()` destroys everything except the store itself.
      const afterReload = await readActiveCircle(store, LIVE);

      expect(afterReload).toEqual({ key: 'friends', restored: true });
    });

    it('should survive a sync that reorders the rings around the remembered key', async () => {
      const store = makeAsyncStore();
      await writeActiveCircle(store, 'close');

      // The peer's snapshot dropped the intake page, shifting every ring one slot left.
      const afterReload = await readActiveCircle(store, k('inner', 'close', 'friends', 'network'));

      expect(afterReload).toEqual({ key: 'close', restored: true });
    });
  });
});
