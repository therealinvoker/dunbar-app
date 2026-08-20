import { DAY_MS } from '@/lib/rhythm';

/**
 * Compact relative label for a past timestamp, e.g. "9d ago", "3w ago", "2mo ago".
 *
 * Counts LOCAL calendar days (via `calendarDaysBetween`), NOT elapsed 24h blocks,
 * so a touchpoint's "Nd ago" label always agrees with the person card's "Last
 * connected N days ago" subtitle (`relativeDayLabel`, same metric). They render
 * the SAME anchoring timestamp, so they must count days identically — otherwise a
 * contact reads e.g. "Last connected 3 days ago" over an "Imported … 2d ago" row
 * (the old `daysSince` floor undercounted by one across a calendar boundary).
 */
export function formatRelative(timestampMs: number, now: number = Date.now()): string {
  const days = calendarDaysBetween(timestampMs, now);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days}d ago`;
  if (days < 60) return `${Math.round(days / 7)}w ago`;
  if (days < 365) return `${Math.round(days / 30)}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}

/**
 * Number of LOCAL calendar days between a past timestamp and now: both instants
 * are normalized to local midnight, then differenced. So Monday 8pm →
 * Tuesday 9am is 1 (a calendar-day crossing), and any two instants on the same
 * local date are 0 — independent of the elapsed clock time. Future timestamps
 * clamp to 0. Contrast with `daysSince` (elapsed 24h blocks, used by rhythm).
 */
export function calendarDaysBetween(timestampMs: number, now: number = Date.now()): number {
  const startOfDay = (ms: number) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const diffMs = startOfDay(now) - startOfDay(timestampMs);
  return Math.max(0, Math.round(diffMs / DAY_MS));
}

/**
 * True when a person's last-contact anchor is a REAL contact falling on the
 * LOCAL calendar day of `now` — i.e. they've been reached out to (texted /
 * called / emailed) or met today. Derived from the stored anchor (`lastContactAt`
 * + `hasRealContact`), so it holds for ANY send path that logs a touchpoint,
 * regardless of which screen initiated it. Placeholder import anchors
 * (`hasRealContact` false — e.g. a contact merely ADDED today) never count, so a
 * freshly-added person is not mistaken for one reached out to.
 */
export function isReachedOutToday(
  lastContactAt: number,
  hasRealContact: boolean,
  now: number = Date.now(),
): boolean {
  return hasRealContact && calendarDaysBetween(lastContactAt, now) === 0;
}

/**
 * Calendar-day relative label for embedding after a prefix (e.g. "Last contact
 * ${…}"): 'today' for the same local date, 'yesterday' for the previous local
 * date, else 'N days ago'. Lowercase by design; future/negative spans clamp to
 * 'today'.
 */
export function relativeDayLabel(timestampMs: number, now: number = Date.now()): string {
  const days = calendarDaysBetween(timestampMs, now);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/**
 * Circle-header reach-out cadence label: the effective interval expressed
 * UNIFORMLY in days — "7 days", "14 days", "30 days" — never the named forms
 * ("Weekly"/"Monthly") or an "Every …" prefix, so every circle reads the same
 * way beside the notification bell. Text ONLY — the bell is a real element
 * (`BellIcon`) rendered next to this string by the header, not a glyph prefix,
 * so it tints to the label's theme color. Singular for a 1-day interval. A
 * non-positive interval means no reach-outs → "Never" (the headers guard that
 * case with "No Rhythm" before calling this). Pure; derives purely from the
 * stored interval so the label always tracks the actual rhythm. Pairs with
 * `BellIcon` in the circle header (see CirclesBoard.web.tsx and
 * app/(tabs)/circles.tsx).
 */
export function cadenceDaysLabel(intervalDays: number): string {
  if (intervalDays <= 0) return 'Never';
  if (intervalDays === 1) return '1 day';
  return `${intervalDays} days`;
}

/** First-letter pair initials for an arbitrary contact name. */
export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Strip a trailing dialing EXTENSION ("x123", "ext 4", "ext. 12", "extension 9",
 * "#123", ";123") from a raw phone string so its digits can never bleed into the
 * number itself. Left un-stripped, an extension LENGTHENS the value (so a
 * `slice(-10)` match key silently shifts off the real trailing digits, and an
 * E.164 canonical grows a bogus suffix) — the exact "extra/missing digit" class
 * of corruption these helpers exist to prevent. Only a trailing marker + digits
 * is removed; the dialable number itself is untouched. Pure.
 */
function stripPhoneExtension(raw: string): string {
  return raw.replace(/\s*(?:ext(?:ension)?\.?|x|#|;)\s*\.?\s*\d+\s*$/i, '');
}

/**
 * Cleaned display/storage form of a phone number: drop any trailing extension,
 * strip spaces and punctuation, keep a single leading "+" when present. Returns
 * '' when there are no digits. Never truncates the number's own digits.
 */
export function normalizePhone(raw: string): string {
  if (!raw) return '';
  const base = stripPhoneExtension(raw.trim());
  const hasPlus = base.startsWith('+');
  const digits = base.replace(/\D/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

/**
 * Canonical MATCH key for identity resolution, robust to country-code
 * differences: drop any extension, digits only, then the last 10. So
 * "+1 (555) 123-4567", "15551234567", "555-123-4567", and
 * "+1 555 123 4567 x88" all collapse to "5551234567". Returns '' for fewer than
 * 7 digits (too short to trust). Never invents a country code. This is a KEY
 * used ONLY for matching — it must NEVER be written back as a person's stored
 * phone value (that is what produced the "+1415844053" digit-short row).
 */
export function phoneKey(raw: string): string {
  if (!raw) return '';
  const digits = stripPhoneExtension(raw).replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.slice(-10);
}

/**
 * Best-effort canonical E.164 phone for STORAGE. Conservative — never corrupts:
 *  - an existing leading "+" is kept, digits after it preserved ("+1 (604)…" → "+16046267072")
 *  - NANP heuristics for plus-less input: 10 digits → "+1XXXXXXXXXX";
 *    11 digits starting with "1" → "+1XXXXXXXXXX"
 *  - anything we can't confidently canonicalize (7-digit local, non-NANP
 *    plus-less international, empty) falls back to the cleaned digits/string via
 *    `normalizePhone`, so no information is invented or lost.
 */
export function toE164(raw: string): string {
  if (!raw) return '';
  const trimmed = stripPhoneExtension(raw.trim());
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return normalizePhone(trimmed);
  if (trimmed.startsWith('+')) return `+${digits}`;
  // "00" is the international call prefix across much of the world (e.g. UK
  // "0044 20 …" → "+44 20 …"): swap it for a leading "+" WITHOUT dropping any
  // national digit. Guarded on length so a bare "00" is left to the fallback.
  if (trimmed.startsWith('00') && digits.length > 2) return `+${digits.slice(2)}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return normalizePhone(trimmed);
}

/**
 * Prettify a stored phone for DISPLAY. Digit-safe by construction — it NEVER
 * drops a digit and NEVER invents grouping that could disguise a corrupt value:
 *  - NANP ("+16046267072" or a bare 10-digit number) → "+1 (604) 626-7072".
 *  - Any OTHER "+"-prefixed value — a non-NANP international number, OR a "+1"
 *    value whose length is NOT a valid 11-digit NANP number (i.e. a corrupt /
 *    digit-short row like "+1415844053") — renders as the canonical
 *    "+<all digits>" so EVERY digit stays visible. We deliberately do NOT apply
 *    3-3-3 grouping here: that is exactly what turned the digit-short
 *    "+1415844053" into a plausible-looking "+1415 844 053" and hid the
 *    corruption. When we can't CONFIDENTLY group, we fall back to the raw
 *    canonical string.
 *  - Anything plus-less/local/unknown is returned cleaned but unchanged.
 */
export function formatPhonePretty(value: string): string {
  if (!value) return value;
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return trimmed;

  const nanpNational =
    trimmed.startsWith('+1') && digits.length === 11
      ? digits.slice(1)
      : !trimmed.startsWith('+') && digits.length === 10
        ? digits
        : '';
  if (nanpNational) {
    return `+1 (${nanpNational.slice(0, 3)}) ${nanpNational.slice(3, 6)}-${nanpNational.slice(6)}`;
  }

  if (trimmed.startsWith('+')) return `+${digits}`;

  return trimmed;
}

/**
 * True when a display name carries NO real name signal — it's made up ONLY of
 * phone-number characters (digits, spaces, and the separators `+ - ( ) .`), or
 * is blank/whitespace. Used to drop "phone-number-as-name" rows that the
 * Messages import creates when a number never resolved to a saved contact
 * (e.g. "16042395733", "+1 (604) 239-5733").
 *
 * A name is kept the moment it contains ANY other character — a latin OR a
 * non-latin letter — so real names, including non-ASCII ones, are never dropped
 * ("John" / "John 2" / "李伟" → false). Blank / whitespace-only names carry no
 * signal and are treated as numeric-only (true) so they're skipped too.
 */
export function isNumericOnlyName(name: string): boolean {
  if (!name || !name.trim()) return true;
  return !/[^0-9+\-().\s]/.test(name);
}

/** Titles/honorifics dropped from the FRONT of a name before matching. */
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'sir', 'madam', 'mx', 'rev', 'fr']);

/**
 * A single token that is clearly an email address: a local part, an "@", and a
 * dotted domain (e.g. "julie@waltherfamily.com"). Used to drop emails that got
 * embedded into a name field on import so they don't pollute name matching.
 * Conservative: "julie@" (no dotted domain) is NOT treated as an email.
 */
const EMAIL_TOKEN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Strip surrounding angle brackets and quotes from a single token so an
 * email-header form like `<addr@domain>` (or `"addr@domain"`) can be tested and
 * used as a bare address. Only edge wrappers are removed — the inner value is
 * left untouched — so it's safe to run on ordinary name/email tokens (a no-op).
 */
function unwrapEmailToken(token: string): string {
  return token.replace(/^[<"']+/, '').replace(/[>"']+$/, '');
}

/**
 * Sanitize a raw email value for STORAGE. Conservative and pure:
 *  - `undefined` for empty/nullish input;
 *  - a `Display Name <addr@domain>` or bare `<addr@domain>` form yields what's
 *    inside the first `<`…`>` pair;
 *  - otherwise strips stray leading/trailing `<`/`>` plus surrounding quotes and
 *    whitespace;
 *  - lowercases the result;
 *  - returns `undefined` when what remains isn't a plausible email (no "@" with
 *    a dotted domain, per `EMAIL_TOKEN`).
 */
export function normalizeEmail(raw: string | null | undefined): string | undefined {
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // `Display Name <addr@domain>` / bare `<addr@domain>`: take what's between the
  // first "<" and the next ">"; otherwise work from the whole trimmed value.
  const open = trimmed.indexOf('<');
  const close = open >= 0 ? trimmed.indexOf('>', open + 1) : -1;
  const inner = open >= 0 && close > open ? trimmed.slice(open + 1, close) : trimmed;
  const cleaned = inner.replace(/^[\s<>"']+/, '').replace(/[\s<>"']+$/, '').toLowerCase();
  return EMAIL_TOKEN.test(cleaned) ? cleaned : undefined;
}

/**
 * Pull an email address that got embedded into a name field on import (e.g.
 * "Julie Herendeen julie@waltherfamily.com") back out as usable contact data.
 * Scans the whitespace-split tokens and, on the FIRST token that is clearly an
 * email (same conservative `EMAIL_TOKEN` semantics as the dedupe path — "@" and
 * a dotted domain — after unwrapping any `<…>`/quote wrapper), returns it
 * lowercased and bracket-free as `email` and the name with that one token
 * removed (whitespace trimmed/collapsed). With no email token it returns the
 * trimmed name unchanged and `email` undefined. Pure; the caller decides
 * whether to persist the extracted email.
 */
export function extractEmbeddedEmail(name: string): { name: string; email?: string } {
  const trimmed = name.trim();
  if (!trimmed) return { name: trimmed };
  const tokens = trimmed.split(/\s+/);
  const idx = tokens.findIndex((t) => EMAIL_TOKEN.test(unwrapEmailToken(t)));
  if (idx < 0) return { name: trimmed };
  const email = unwrapEmailToken(tokens[idx]).toLowerCase();
  const rest = [...tokens.slice(0, idx), ...tokens.slice(idx + 1)].join(' ');
  return { name: rest, email };
}

/**
 * Strip trailing noise that isn't part of a person's actual name: a
 * " @ location" qualifier (e.g. "Tara @ Vancouver" → "Tara") and any trailing
 * parenthetical / bracketed segment ("(external)", "[EN]"). Conservative — only
 * clearly-noise suffixes are removed.
 */
function stripNameQualifiers(raw: string): string {
  let s = raw.trim();
  const at = s.indexOf(' @ ');
  if (at >= 0) s = s.slice(0, at).trim();
  let prev: string;
  do {
    prev = s;
    s = s.replace(/[([{][^)\]}]*[)\]}]\s*$/, '').trim();
  } while (s !== prev);
  return s;
}

// The token rules below are UNICODE-AWARE, matching the convention already used by
// `lib/diagnostics/scrub.ts`. `[A-Za-z0-9]` does not mean "a name character" — it means
// "an ASCII name character" — so an ASCII-only edge trim silently DELETES the accented
// edge of a name ("Blondé" → "Blond", "Émile" → "mile") and erases a wholly non-Latin
// token ("Иванова", "李") outright. We keep any Unicode letter, combining mark or digit,
// which also makes the trim honour both the precomposed (U+00E9) and combining
// (`e` + U+0301) spellings of the same name. The `u` flag additionally makes these
// operate on CODE POINTS, so an astral-plane letter is never split mid-surrogate.
const NAME_EDGE_JUNK_RE = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

/**
 * True when a TRAILING token is noise rather than a name: a middle initial ("M.",
 * "É."), or a token with no letters at all. Counted in Unicode letters, with one
 * carve-out — a lone UNCASED letter (`\p{Lo}`: Han, Arabic, Hebrew, Thai…) is a
 * whole name component, never an initial, so "小明 王" keeps its one-character
 * surname while "Jane Doe M" still drops the initial.
 */
function isTrailingNameNoise(token: string): boolean {
  const letters = token.match(/\p{L}/gu) ?? [];
  return letters.length < 2 && !letters.some((ch) => /\p{Lo}/u.test(ch));
}

/**
 * Ordered name tokens with original casing preserved, after: stripping a
 * trailing "@ location"/parenthetical qualifier, reordering a classic
 * `Last, First [Middle]` comma form to `First … Last`, trimming edge
 * punctuation, dropping leading honorifics, and dropping trailing
 * single-letter / punctuation-only noise. Real name tokens are never discarded.
 */
export function personNameParts(raw: string): string[] {
  if (!raw) return [];
  let s = stripNameQualifiers(raw);

  // "Last, First [Middle]" → "First [Middle] Last" — only the classic form
  // where a single surname token precedes the comma (never "Jane Doe, Jr").
  const comma = s.indexOf(',');
  if (comma >= 0) {
    const before = s.slice(0, comma).trim();
    const after = s.slice(comma + 1).trim();
    if (before && after && !before.includes(' ')) s = `${after} ${before}`;
  }

  let parts = s
    .split(/\s+/)
    // Drop tokens that are clearly email addresses (an email embedded into the
    // name field on import); tested before edge-punctuation stripping so the
    // "@" and dotted domain are still intact, and after unwrapping any
    // `<addr@domain>`/quote wrapper so bracketed forms are recognized too.
    .filter((t) => !EMAIL_TOKEN.test(unwrapEmailToken(t)))
    .map((t) => t.replace(NAME_EDGE_JUNK_RE, ''))
    .filter(Boolean);
  // Drop leading honorifics ("Dr", "Mr.").
  while (parts.length > 1 && HONORIFICS.has(parts[0].toLowerCase().replace(/\./g, ''))) {
    parts = parts.slice(1);
  }
  // Drop trailing single-letter / punctuation-only noise (keep ≥2-letter tokens).
  while (parts.length > 1 && isTrailingNameNoise(parts[parts.length - 1])) {
    parts = parts.slice(0, -1);
  }
  return parts;
}

/**
 * Cleaned DISPLAY/storage form of a person name:
 * "Finnegan, Tara @ Vancouver" → "Tara Finnegan". Falls back to the trimmed
 * original when nothing survives cleaning.
 */
export function normalizePersonName(raw: string): string {
  const parts = personNameParts(raw);
  return parts.length ? parts.join(' ') : raw.trim();
}

/**
 * Turn an email-local-part style token into a spaced, title-cased name:
 * "leah.vanidestine" → "Leah Vanidestine", "first_last" → "First Last",
 * "john.doe2024" → "John Doe". Conservative and pure — leaves anything that
 * isn't a splittable handle untouched:
 *  - already-spaced names and anything containing "@" are returned unchanged;
 *  - the token is split on ".", "_" and "-", each piece stripped of non-letters
 *    and title-cased;
 *  - if fewer than two non-empty pieces survive (single-word handles like
 *    "madonna" or "noreply"), the ORIGINAL input is returned unchanged.
 */
export function prettifyLocalPartName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(' ') || trimmed.includes('@')) return raw;
  const parts = trimmed
    .split(/[._-]/)
    .map((p) => p.replace(/[^A-Za-z]/g, ''))
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase());
  return parts.length < 2 ? raw : parts.join(' ');
}

/**
 * Lowercase, letters-only MATCH tokens for a person name, in first→last order
 * after cleaning (see `personNameParts`). Sort the result for an
 * order-independent key so "Finnegan, Tara" and "Tara Finnegan" line up.
 *
 * Diacritics are FOLDED (decompose, then drop the combining marks) rather than
 * deleted, so "José" keys as `jose` and matches a plainly-spelled "Jose" — an
 * ASCII `[^a-z]` filter keyed it as `jos` and matched neither spelling. Letters
 * outside Latin survive the fold, so a Cyrillic or Han name gets a real key
 * instead of an empty one. Folding is right HERE (a match key is meant to be
 * lossy) and wrong on the display path, which keeps the name verbatim.
 */
export function nameTokens(raw: string): string[] {
  return personNameParts(raw)
    .map((t) =>
      t
        .normalize('NFD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/\P{L}+/gu, ''),
    )
    .filter(Boolean);
}

/** How a person's name reads on screen — a non-destructive DISPLAY choice. */
export type NameOrder = 'first-last' | 'last-first';

/**
 * Render a stored name for display in the chosen order WITHOUT mutating storage.
 * Splits with `personNameParts` (so "Finnegan, Tara @ Vancouver" is cleaned to
 * "Tara Finnegan" first), treats the LAST token as the surname and everything
 * before it as given name(s):
 *  - 'first-last' → "Tara Finnegan" / "Mary Anne Smith"
 *  - 'last-first' → "Finnegan, Tara" / "Smith, Mary Anne"
 * Names it can't confidently split (single token, or nothing left after
 * cleaning) are returned as the cleaned name unchanged — never reordered.
 */
export function formatDisplayName(name: string, order: NameOrder = 'first-last'): string {
  const parts = personNameParts(name);
  if (parts.length < 2) return parts[0] ?? name.trim();
  const surname = parts[parts.length - 1];
  const given = parts.slice(0, -1).join(' ');
  return order === 'last-first' ? `${surname}, ${given}` : `${given} ${surname}`;
}

/**
 * True when `a` and `b` are within a single edit — one insertion, deletion, or
 * substitution ("finnegan" ⇄ "finnigan"). A bounded, early-exiting Levenshtein
 * (≤ 1): O(n), no allocation, for near-duplicate name-token matching.
 */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;

  if (la === lb) {
    // Same length → at most one substitution allowed.
    let diffs = 0;
    for (let i = 0; i < la; i += 1) {
      if (a[i] !== b[i]) {
        diffs += 1;
        if (diffs > 1) return false;
      }
    }
    return true;
  }

  // Lengths differ by one → the shorter must be the longer with one char removed.
  const short = la < lb ? a : b;
  const long = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let edited = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
    } else {
      if (edited) return false;
      edited = true;
      j += 1; // consume the extra char in the longer string
    }
  }
  return true;
}
