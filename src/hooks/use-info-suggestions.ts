import { useSyncExternalStore } from 'react';

import type { InfoField } from '@/data/types';

/**
 * TEXT-BACK "Suggested updates" store — the app-side home for the proposals the desktop sweep
 * delivers (via `DesktopInfoSuggestionsBridge`). Each entry is ONE proposed field-update for one
 * friend, awaiting the user's explicit per-field Accept/Reject on that friend's detail card.
 *
 * Module-level store mirroring `use-success-toast` / the theme + name-order preference stores: a
 * lightweight `useSyncExternalStore` slice keyed by `personId` so the friend card renders reactively
 * and a dismissed toast never loses the suggestions (they stay retrievable on the card). Nothing here
 * applies anything — the card applies through the existing repository seam on Accept.
 */
export type InfoSuggestion = {
  /**
   * The info-request token this proposal answers, when it answers one (text-back). Applied/closed via
   * the token repository seam. ABSENT for an UNSOLICITED update (a shared iPhone contact-card / vCard),
   * which the desktop matches by sender handle → personId — those Accept via the person-scoped seam.
   */
  token?: string;
  personId: string;
  /** The requested field this proposal fills. */
  field: InfoField;
  /** The proposed NEW value (string for email/phone/address; `{month,day,year?}` for birthday). */
  value: unknown;
  /** A short excerpt of the friend's reply, shown on the card for context (never auto-applied). */
  replyExcerpt: string;
  /** When the suggestion arrived (ms) — newest first ordering + de-dupe tie-break. */
  receivedAt: number;
};

// A single shared empty array so `useSyncExternalStore` returns a STABLE reference for a person with
// no suggestions (a fresh `[]` each read would loop the store).
const EMPTY: InfoSuggestion[] = [];

let byPerson = new Map<string, InfoSuggestion[]>();
// A cached, newest-first FLATTENING of every person's suggestions. Recomputed once per change (in
// `emit`) so the app-wide selectors (`useAllInfoSuggestions` / `getAllInfoSuggestions`) — which back
// the persistent toast + the Assistant review list — return a STABLE reference between changes, the
// way `useSyncExternalStore` requires. Empty → the shared `EMPTY`, so "nothing pending" is a stable
// identity too.
let flatCache: InfoSuggestion[] = EMPTY;
const listeners = new Set<() => void>();

/** Recompute the flat, newest-first snapshot of all suggestions across people. */
function recomputeFlat(): void {
  const all: InfoSuggestion[] = [];
  for (const list of byPerson.values()) all.push(...list);
  flatCache = all.length ? all.sort((a, b) => b.receivedAt - a.receivedAt) : EMPTY;
}

function emit(): void {
  recomputeFlat();
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * Stable per-field key so a re-swept proposal REPLACES (not duplicates) the same field. Keyed by
 * token+field for a text-back proposal; a token-less (vCard) proposal keys on field alone within the
 * person, so a re-shared card's field replaces the prior one rather than stacking.
 */
function keyOf(s: Pick<InfoSuggestion, 'token' | 'field'>): string {
  return `${s.token ?? ''}::${s.field}`;
}

/**
 * PURE: merge `incoming` suggestions for one person into their `existing` list, de-duping by
 * token+field (the newest wins) and ordering newest-first. Exposed for unit tests.
 */
export function mergeSuggestions(
  existing: InfoSuggestion[],
  incoming: InfoSuggestion[],
): InfoSuggestion[] {
  const merged = new Map<string, InfoSuggestion>();
  for (const s of existing) merged.set(keyOf(s), s);
  for (const s of incoming) merged.set(keyOf(s), s); // newest write wins for the same token+field
  return [...merged.values()].sort((a, b) => b.receivedAt - a.receivedAt);
}

/**
 * Add/merge a batch of suggestions. Groups by `personId`, merges into each person's existing list
 * (de-duped by token+field), and only replaces the arrays of AFFECTED persons so unrelated cards
 * don't re-render. A whitespace/blank `personId` or `token` entry is ignored.
 */
export function addInfoSuggestions(incoming: InfoSuggestion[]): void {
  if (!Array.isArray(incoming) || incoming.length === 0) return;
  const grouped = new Map<string, InfoSuggestion[]>();
  for (const s of incoming) {
    // A `token` is OPTIONAL (unsolicited vCard updates carry none) — only personId + field are required.
    if (!s || !s.personId || !s.field) continue;
    const list = grouped.get(s.personId) ?? [];
    list.push(s);
    grouped.set(s.personId, list);
  }
  if (grouped.size === 0) return;

  const next = new Map(byPerson);
  for (const [personId, list] of grouped) {
    next.set(personId, mergeSuggestions(next.get(personId) ?? [], list));
  }
  byPerson = next;
  emit();
}

/**
 * Remove ONE resolved (accepted/rejected) suggestion; drops the person's key when it empties. `token`
 * is optional — a token-less (vCard) suggestion is matched on field alone (both sides normalize an
 * absent token to '').
 */
export function removeInfoSuggestion(personId: string, token: string | undefined, field: InfoField): void {
  const current = byPerson.get(personId);
  if (!current) return;
  const kept = current.filter((s) => !((s.token || '') === (token || '') && s.field === field));
  const next = new Map(byPerson);
  if (kept.length) next.set(personId, kept);
  else next.delete(personId);
  byPerson = next;
  emit();
}

/** Remove ALL suggestions for a token on a person (Accept all / Dismiss all). */
export function removeInfoSuggestionsForToken(personId: string, token: string): void {
  const current = byPerson.get(personId);
  if (!current) return;
  const kept = current.filter((s) => s.token !== token);
  const next = new Map(byPerson);
  if (kept.length) next.set(personId, kept);
  else next.delete(personId);
  byPerson = next;
  emit();
}

/** Test/reset hook: drop all pending suggestions. */
export function clearInfoSuggestions(): void {
  if (byPerson.size === 0) return;
  byPerson = new Map();
  emit();
}

/** Reactive suggestions for one person (stable empty array when none). */
export function useInfoSuggestionsForPerson(personId: string): InfoSuggestion[] {
  return useSyncExternalStore(
    subscribe,
    () => byPerson.get(personId) ?? EMPTY,
    () => EMPTY,
  );
}

/**
 * Non-reactive snapshot of EVERY pending suggestion across all people, newest-first. The single
 * source of truth the persistent toast + the Assistant review list both derive from; stable between
 * changes (shared `EMPTY` when nothing is pending).
 */
export function getAllInfoSuggestions(): InfoSuggestion[] {
  return flatCache;
}

/** Reactive version of {@link getAllInfoSuggestions} — the app-wide pending list. */
export function useAllInfoSuggestions(): InfoSuggestion[] {
  return useSyncExternalStore(
    subscribe,
    getAllInfoSuggestions,
    () => EMPTY,
  );
}
