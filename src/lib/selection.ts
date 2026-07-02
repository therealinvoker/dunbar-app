/**
 * Pure transitions for a multi-select set of contact ids. Kept side-effect free
 * so the Circles search screen can drive selection state through them and they
 * stay trivially unit-testable. Every function returns a NEW set (never mutates
 * its input) so React state updates get a fresh reference.
 */

/** Toggle `id`: remove it if present, otherwise add it. */
export function toggleSelection(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Ensure `id` is selected, preserving the rest of the current selection. */
export function addSelection(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  next.add(id);
  return next;
}
