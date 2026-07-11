/**
 * Pure model for the A-Z speed scroller shown on large circles (>200 contacts):
 * flattens a circle's members into an interleaved header/row list for a single
 * FlatList with `stickyHeaderIndices`, plus the geometry and letter maps the
 * side index bar needs.
 *
 * Sorting and sectioning key off the person's GIVEN (first) name — never the
 * display-name formatter, which can render surname-first under the last-first
 * preference. So the scroller always reads and jumps by first name.
 */
import { personNameParts } from '@/lib/format';

/** Sticky letter-header footprint (px). Kept small so it reads as a divider. */
export const SECTION_HEADER_HEIGHT = 28;
/** Person-row footprint (px): card height (66) + gap (10), matching the list. */
export const SECTION_ROW_HEIGHT = 76;

/** The full index-bar alphabet: A–Z first, then a trailing `#` bucket. */
export const ALPHABET: readonly string[] = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
  '#',
];

/** A sticky letter divider between sections. */
export type HeaderRow = { type: 'header'; letter: string };
/** A single contact row carrying its source item. */
export type PersonRow<T> = { type: 'row'; person: T };
/** One entry in the flattened list: either a letter header or a contact. */
export type SectionRow<T> = HeaderRow | PersonRow<T>;

/** The flattened, sectioned model plus everything the list + bar consume. */
export type SectionedModel<T> = {
  /** Interleaved header/person rows, sorted A–Z by first name. */
  rows: SectionRow<T>[];
  /** Indices of the header rows in `rows` (FlatList `stickyHeaderIndices`). */
  stickyHeaderIndices: number[];
  /** Prefix-sum pixel offsets, length `rows.length + 1`, for O(1) getItemLayout. */
  offsets: number[];
  /** Present section letter → its header row index (for bar taps/scrubs). */
  letterToRowIndex: Record<string, number>;
  /** Ordered list of the section letters that are actually present. */
  letters: string[];
};

/**
 * The GIVEN (first) name used for sorting and sectioning: the first cleaned
 * name token per `personNameParts`, falling back to the trimmed raw name when
 * nothing survives cleaning. So "Finnegan, Tara" and "Tara Finnegan" both key
 * off "Tara".
 */
export function firstNameOf(name: string): string {
  const parts = personNameParts(name);
  return parts[0] ?? name.trim();
}

/** The section letter for an already-derived GIVEN name (no re-parsing). */
function letterOfFirstName(first: string): string {
  const ch = first.trim().charAt(0).toUpperCase();
  return ch >= 'A' && ch <= 'Z' ? ch : '#';
}

/**
 * The section letter for a name: the uppercased first meaningful character of
 * its GIVEN name. Only A–Z are distinct letters; digits, symbols, and anything
 * else bucket under `#` so every section maps onto the A–Z + `#` index bar.
 */
export function sectionLetter(name: string): string {
  return letterOfFirstName(firstNameOf(name));
}

/**
 * Flatten already-membership-scoped `members` into an A–Z (by first name)
 * sectioned model. Members are sorted here by first name (case-insensitive)
 * rather than assuming an incoming order, so callers can pass the raw circle
 * bucket. `getName` extracts each item's stored name.
 */
export function buildSectionedRows<T>(
  members: readonly T[],
  getName: (item: T) => string,
): SectionedModel<T> {
  // Derive each member's given name (and its section letter) exactly ONCE, then
  // sort on the cached string. Name parsing is comparatively expensive, so
  // resolving it up front turns a large circle's cost from O(n log n) parses
  // (two per comparison) into O(n) — the difference between a smooth reload and
  // a visible stutter when a >200 circle re-buckets on a store bump.
  const decorated = members.map((item) => {
    const first = firstNameOf(getName(item));
    return { item, first, letter: letterOfFirstName(first) };
  });
  decorated.sort((a, b) => a.first.localeCompare(b.first, undefined, { sensitivity: 'base' }));

  const rows: SectionRow<T>[] = [];
  const stickyHeaderIndices: number[] = [];
  const letterToRowIndex: Record<string, number> = {};
  const letters: string[] = [];
  let currentLetter: string | null = null;

  for (const { item, letter } of decorated) {
    if (letter !== currentLetter) {
      currentLetter = letter;
      const headerIndex = rows.length;
      rows.push({ type: 'header', letter });
      stickyHeaderIndices.push(headerIndex);
      letterToRowIndex[letter] = headerIndex;
      letters.push(letter);
    }
    rows.push({ type: 'row', person: item });
  }

  const offsets = new Array<number>(rows.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const height = rows[i]!.type === 'header' ? SECTION_HEADER_HEIGHT : SECTION_ROW_HEIGHT;
    offsets[i + 1] = offsets[i]! + height;
  }

  return { rows, stickyHeaderIndices, offsets, letterToRowIndex, letters };
}

/**
 * Resolve a tapped/scrubbed alphabet `letter` (from the full A–Z + `#` bar) to
 * a header row index. A present letter maps directly; a letter with no section
 * jumps forward to the next present letter's section, or falls back to the
 * closest present letter before it. Returns null only when there are no
 * sections at all.
 */
export function resolveLetterRowIndex(
  letter: string,
  letterToRowIndex: Record<string, number>,
  alphabet: readonly string[] = ALPHABET,
): number | null {
  const direct = letterToRowIndex[letter];
  if (direct !== undefined) return direct;

  const start = alphabet.indexOf(letter);
  if (start === -1) return null;

  for (let i = start + 1; i < alphabet.length; i += 1) {
    const idx = letterToRowIndex[alphabet[i]!];
    if (idx !== undefined) return idx;
  }
  for (let i = start - 1; i >= 0; i -= 1) {
    const idx = letterToRowIndex[alphabet[i]!];
    if (idx !== undefined) return idx;
  }
  return null;
}
