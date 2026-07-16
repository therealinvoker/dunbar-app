/**
 * Per-circle inclusion scope — the shared "which circles is this feature on for"
 * model, factored out so the Birthday and Rhythm reminder features stay in
 * lock-step. Pure (no I/O): every rule here is unit-tested in isolation.
 *
 * The single source of truth for the "default ON for every circle except the
 * terminal Network group and the intake New inbox" rule, plus tolerant
 * persistence of the per-circle override blob.
 */

import { INTAKE_CIRCLE_KEY, TERMINAL_CIRCLE_KEY } from '@/lib/circles';

/** Per-circle inclusion overrides, keyed by circle key. Absent ⇒ use the default. */
export type CircleScope = Record<string, boolean>;

/**
 * Default inclusion for a circle: everything is ON except the terminal
 * "Network" group and the intake "New" inbox — both are unsorted holding areas
 * the user hasn't decided are real relationships yet, so we don't spam reminders
 * for a freshly-imported address book. New/custom circles start ON.
 */
export function defaultCircleIncluded(circleKey: string): boolean {
  return circleKey !== TERMINAL_CIRCLE_KEY && circleKey !== INTAKE_CIRCLE_KEY;
}

/** Whether a circle is in scope: an explicit toggle wins, else the default. */
export function isCircleIncluded(circleKey: string, scope: CircleScope): boolean {
  const override = scope[circleKey];
  return typeof override === 'boolean' ? override : defaultCircleIncluded(circleKey);
}

/** Parse the persisted scope blob into overrides (tolerant of junk). */
export function parseScope(raw: string | undefined): CircleScope {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: CircleScope = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Serialize scope overrides for persistence. */
export function serializeScope(scope: CircleScope): string {
  return JSON.stringify(scope);
}
