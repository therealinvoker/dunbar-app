/**
 * User-defined ("Custom") conversation starters — pure data + tiny helpers, no
 * React and no side effects, so both the picker UI and the iMessage bridge can
 * import it and it can be unit-tested on its own (mirrors `conversation-starters.ts`,
 * which stays entirely curated-data and never learns about user data).
 *
 * The list is a plain JSON array of user strings persisted LOCALLY in the app's
 * settings table under {@link CONVERSATION_STARTERS_CUSTOM_KEY} (so it rides the
 * paired-device DB sync automatically — no new backend). Entries are trimmed,
 * non-empty, de-duplicated (exact, trimmed), and capped at {@link MAX_CUSTOM_STARTERS}.
 * Like the curated ones they may carry the shared `{firstname}` token, so the
 * picker runs each through `personalizeStarter` for its preview.
 */

/** Settings key under which the user's custom starters are persisted (JSON string[]). */
export const CONVERSATION_STARTERS_CUSTOM_KEY = 'conversation_starters_custom';

/**
 * A sane upper bound on saved custom starters. Generous enough that no real user
 * hits it, small enough that the JSON blob (and the App Group snapshot the
 * extension reads) stays tiny.
 */
export const MAX_CUSTOM_STARTERS = 50;

/**
 * Clean an arbitrary list into the canonical stored form: keep only non-empty
 * trimmed strings, drop exact duplicates (first occurrence wins), and cap at
 * {@link MAX_CUSTOM_STARTERS}. The single normalizer used by every read/write so
 * the persisted value, the in-memory list, and the extension snapshot never drift.
 */
export function normalizeCustomStarters(list: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_CUSTOM_STARTERS) break;
  }
  return out;
}

/**
 * Parse the persisted setting value into a clean starter list. Tolerates a
 * missing value, malformed JSON, and a non-array payload — all yield `[]` so a
 * corrupt row can never crash the picker.
 */
export function parseCustomStarters(raw: string | undefined | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? normalizeCustomStarters(parsed) : [];
}

/** Serialize a starter list to the persisted JSON string (normalized first). */
export function serializeCustomStarters(items: readonly string[]): string {
  return JSON.stringify(normalizeCustomStarters(items));
}

/**
 * Append `text` to the list, returning the new normalized list. A blank or
 * duplicate `text`, or an add past the cap, is a no-op (returns the normalized
 * current list unchanged).
 */
export function addCustomStarter(items: readonly string[], text: string): string[] {
  return normalizeCustomStarters([...items, text]);
}

/** Remove the entry at `index`, returning the new normalized list. */
export function removeCustomStarter(items: readonly string[], index: number): string[] {
  return normalizeCustomStarters(items.filter((_, i) => i !== index));
}

/**
 * Replace the entry at `index` with `text`, returning the new normalized list.
 * Clearing the text (empty after trim) drops the row — an edit-to-empty behaves
 * like a delete — and an edit that collides with another entry is de-duplicated.
 */
export function updateCustomStarter(
  items: readonly string[],
  index: number,
  text: string,
): string[] {
  return normalizeCustomStarters(items.map((item, i) => (i === index ? text : item)));
}
