import { useCallback, useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';
import { formatDisplayName, type NameOrder } from '@/lib/format';

const NAME_ORDER_KEY = 'name_order';

// Module-level store so every name render site reacts to a preference change
// without threading a context through the whole tree. Initialized synchronously
// from the database at startup via `loadNameOrderSync()`. Mirrors the theme
// preference store in `use-theme.ts`.
let nameOrder: NameOrder = 'first-last';
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): NameOrder {
  return nameOrder;
}

/** Load the saved preference synchronously, before the first render. */
export function loadNameOrderSync(): void {
  const saved = getSettingSync(NAME_ORDER_KEY);
  if (saved === 'first-last' || saved === 'last-first') {
    nameOrder = saved;
  }
}

/** Update the preference, notify subscribers immediately, and persist it. */
export function setNameOrder(order: NameOrder): void {
  if (order === nameOrder) return;
  nameOrder = order;
  emit();
  void setSetting(NAME_ORDER_KEY, order);
}

/** Reactive name-order preference plus its setter. */
export function useNameOrder(): { order: NameOrder; setOrder: (order: NameOrder) => void } {
  const order = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { order, setOrder: setNameOrder };
}

/**
 * Returns a stable `(name) => string` formatter bound to the current name-order
 * preference. Use at any name render site so flipping the toggle re-renders the
 * displayed name live, without ever mutating the stored `name`.
 */
export function useDisplayName(): (name: string) => string {
  const order = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useCallback((name: string) => formatDisplayName(name, order), [order]);
}
