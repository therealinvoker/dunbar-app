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
