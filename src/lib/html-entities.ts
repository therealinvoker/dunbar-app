/**
 * Minimal, dependency-free HTML-entity decoder for calendar-sourced text.
 *
 * Google Calendar returns event descriptions (and occasionally titles) with
 * HTML entities — e.g. `Vancouver&#39;s newest restaurant` — which would
 * otherwise render literally in the Where card. This decodes the common named
 * entities plus any numeric (decimal `&#39;`) or hex (`&#x27;`) reference.
 * Framework-agnostic and side-effect-free so it can run at import time.
 */

/** The handful of named entities that show up in calendar text. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const ENTITY_RE = /&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g;

/** Turn a single entity body (the part between `&` and `;`) into its character. */
function decodeEntityBody(body: string): string | undefined {
  if (body[0] === '#') {
    const isHex = body[1] === 'x' || body[1] === 'X';
    const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return undefined;
    try {
      return String.fromCodePoint(code);
    } catch {
      return undefined;
    }
  }
  return NAMED_ENTITIES[body.toLowerCase()];
}

/**
 * Decode HTML entities in `input`. Unknown entities are left untouched, and text
 * with no entities is returned as-is, so it's safe to apply to already-clean
 * strings (idempotent for our supported set).
 */
export function decodeHtmlEntities(input: string): string {
  if (!input || input.indexOf('&') === -1) return input;
  return input.replace(ENTITY_RE, (match, body: string) => {
    const decoded = decodeEntityBody(body);
    return decoded ?? match;
  });
}

/**
 * `<br>` (any spacing/self-closing form) plus the CLOSE of common block elements —
 * these imply a visual line break in the source markup.
 */
const BLOCK_BREAK_RE =
  /<\s*br\s*\/?\s*>|<\s*\/\s*(?:p|div|li|ul|ol|tr|table|h[1-6]|blockquote|section|article|header|footer)\s*>/gi;
/** Any remaining HTML tag (opening, closing, self-closing, with attributes). */
const TAG_RE = /<[^>]*>/g;

/**
 * Convert calendar-sourced HTML to readable plain text, preserving structural line
 * breaks. Google Calendar descriptions contain real tags (`<b>`, `<br>`, `<p>`,
 * `<a href>`, `<ul>/<li>`) that would otherwise render literally.
 *
 * Order matters: convert breaks → strip remaining tags → decode entities. Decoding
 * last means an encoded `&lt;b&gt;` can't turn into a live tag that we then fail to
 * strip. Finally collapse runs of spaces and blank lines. Line breaks are KEPT so
 * the expanded view reads naturally; use {@link htmlToInlineText} for a one-line form.
 */
export function htmlToPlainText(input: string): string {
  if (!input) return input;
  const withBreaks = input.replace(BLOCK_BREAK_RE, '\n');
  const stripped = withBreaks.replace(TAG_RE, '');
  const decoded = decodeHtmlEntities(stripped);
  return decoded
    .replace(/[^\S\n]+/g, ' ') // collapse horizontal whitespace, keep newlines
    .replace(/ *\n */g, '\n') // trim spaces around newlines
    .replace(/\n{3,}/g, '\n\n') // at most one blank line between blocks
    .trim();
}

/**
 * Like {@link htmlToPlainText} but flattened to a single line (newlines → spaces) —
 * for one-row contexts like the card preview, title, and location.
 */
export function htmlToInlineText(input: string): string {
  if (!input) return input;
  return htmlToPlainText(input)
    .replace(/\s+/g, ' ')
    .trim();
}
