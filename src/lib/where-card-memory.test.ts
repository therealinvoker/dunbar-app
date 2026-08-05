/// <reference types="jest" />
import {
  readCardCollapsed,
  readCardCollapsedSync,
  resolveCardCollapsed,
  serializeCardCollapsed,
  WHERE_CARD_COLLAPSED_STORAGE_KEY,
  writeCardCollapsed,
  writeCardCollapsedSync,
} from './where-card-memory';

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

describe('where-card-memory', () => {
  describe('serializeCardCollapsed', () => {
    it('should encode collapsed as "1" and expanded as "0"', () => {
      const collapsed = serializeCardCollapsed(true);
      const expanded = serializeCardCollapsed(false);

      expect(collapsed).toBe('1');
      expect(expanded).toBe('0');
    });
  });

  describe('resolveCardCollapsed', () => {
    it('should read "1" as collapsed and "0" as expanded regardless of the default', () => {
      const collapsed = resolveCardCollapsed('1', false);
      const expanded = resolveCardCollapsed('0', true);

      expect(collapsed).toBe(true);
      expect(expanded).toBe(false);
    });

    it('should fall back to the default when nothing is stored', () => {
      const onMobile = resolveCardCollapsed(null, true);
      const onDesktop = resolveCardCollapsed(null, false);

      expect(onMobile).toBe(true);
      expect(onDesktop).toBe(false);
    });

    it('should fall back to the default for malformed values', () => {
      const empty = resolveCardCollapsed('', true);
      const whitespace = resolveCardCollapsed(' 1 ', true);
      const unexpectedToken = resolveCardCollapsed('true', true);
      const nonString = resolveCardCollapsed({ collapsed: true }, true);
      const undefinedValue = resolveCardCollapsed(undefined, true);

      expect(empty).toBe(true);
      expect(whitespace).toBe(true);
      expect(unexpectedToken).toBe(true);
      expect(nonString).toBe(true);
      expect(undefinedValue).toBe(true);
    });

    it('should default to COLLAPSED for the mobile first-run (no value, default true)', () => {
      const firstRun = resolveCardCollapsed(null, true);

      expect(firstRun).toBe(true);
    });
  });

  describe('synchronous store', () => {
    it('should round-trip a collapsed write and a read', () => {
      const store = makeSyncStore();

      writeCardCollapsedSync(store, true);
      const restored = readCardCollapsedSync(store, false);

      expect(restored).toBe(true);
    });

    it('should round-trip an expanded write and a read', () => {
      const store = makeSyncStore();

      writeCardCollapsedSync(store, false);
      const restored = readCardCollapsedSync(store, true);

      expect(restored).toBe(false);
    });

    it('should write under the shared storage key', () => {
      const store = makeSyncStore();

      writeCardCollapsedSync(store, true);
      const written = store.map.get(WHERE_CARD_COLLAPSED_STORAGE_KEY);

      expect(written).toBe('1');
    });

    it('should fall back to the default when the store has never been written', () => {
      const store = makeSyncStore();

      const restored = readCardCollapsedSync(store, true);

      expect(restored).toBe(true);
    });

    it('should fall back to the default when the store throws on read', () => {
      const store = {
        getItem: () => {
          throw new Error('storage disabled');
        },
        setItem: () => undefined,
      };

      const restored = readCardCollapsedSync(store, true);

      expect(restored).toBe(true);
    });

    it('should swallow a write failure', () => {
      const store = {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      };

      const write = () => writeCardCollapsedSync(store, true);

      expect(write).not.toThrow();
    });

    it('should tolerate an absent store', () => {
      const restored = readCardCollapsedSync(null, true);

      expect(restored).toBe(true);
    });
  });

  describe('asynchronous store', () => {
    it('should round-trip a collapsed write and a read', async () => {
      const store = makeAsyncStore();

      await writeCardCollapsed(store, true);
      const restored = await readCardCollapsed(store, false);

      expect(restored).toBe(true);
    });

    it('should round-trip an expanded write and a read', async () => {
      const store = makeAsyncStore();

      await writeCardCollapsed(store, false);
      const restored = await readCardCollapsed(store, true);

      expect(restored).toBe(false);
    });

    it('should write under the shared storage key', async () => {
      const store = makeAsyncStore();

      await writeCardCollapsed(store, false);
      const written = store.map.get(WHERE_CARD_COLLAPSED_STORAGE_KEY);

      expect(written).toBe('0');
    });

    it('should fall back to the default when nothing was ever written', async () => {
      const store = makeAsyncStore();

      const restored = await readCardCollapsed(store, true);

      expect(restored).toBe(true);
    });

    it('should fall back to the default when the store rejects on read', async () => {
      const store = {
        getItem: () => Promise.reject(new Error('storage unavailable')),
        setItem: () => Promise.resolve(),
      };

      const restored = await readCardCollapsed(store, true);

      expect(restored).toBe(true);
    });

    it('should swallow a rejected write', async () => {
      const store = {
        getItem: () => Promise.resolve(null),
        setItem: () => Promise.reject(new Error('quota exceeded')),
      };

      const write = writeCardCollapsed(store, true);

      await expect(write).resolves.toBeUndefined();
    });

    it('should tolerate an absent store', async () => {
      const restored = await readCardCollapsed(null, true);

      expect(restored).toBe(true);
    });
  });

  describe('cold boot after a post-sync reload', () => {
    it('should restore the remembered expanded state once every in-memory value is gone', async () => {
      // The write happens in the pre-reload session…
      const store = makeAsyncStore();
      await writeCardCollapsed(store, false);

      // …and the JS-bundle restart destroys everything except the store itself. A
      // mobile cold boot seeds the COLLAPSED default, so the stored '0' must win.
      const afterReload = await readCardCollapsed(store, true);

      expect(afterReload).toBe(false);
    });

    it('should keep the mobile default collapsed on a genuine first run', async () => {
      const store = makeAsyncStore();

      const firstRun = await readCardCollapsed(store, true);

      expect(firstRun).toBe(true);
    });
  });
});
