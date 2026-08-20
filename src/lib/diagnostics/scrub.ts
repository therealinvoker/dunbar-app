// ─────────────────────────────────────────────────────────────────────────────
// THE SAFETY NET for crash/error diagnostics.
//
// Dunbar's user-facing promise is that message and email text never leaves the
// device, and a Dunbar database IS a person's entire social graph. Diagnostics
// therefore operate under one HARD RULE, identical to the desktop profiler's
// (`dunbar-desktop/lib/diagnostics/redact.js`): a report carries SHAPES, TYPES,
// COUNTS, CODE LOCATIONS and TIMINGS — never data.
//
// Two independent defences enforce that, and BOTH are deliberate:
//
//   1. ALLOWLIST (the real guarantee). `buildEvent` in ./event.ts assembles the
//      payload field by field. Nothing is auto-collected — no breadcrumbs, no
//      console capture, no network capture, no request bodies, no local
//      variables, no device identifiers. A value can only be sent if some line
//      of our code chose to send it.
//
//   2. SCRUBBER (this file, the net under the allowlist). Every free-form string
//      that survives the allowlist — an error message, an exception value, a
//      stack frame path — is rewritten here first. This exists because error
//      messages interpolate data: `throw new Error(\`failed for ${p.name}\`)` is
//      an entirely normal line to write, and no review process catches every one
//      of them forever. The scrubber assumes it WILL happen and is tuned to
//      destroy data at the cost of some fidelity, never the reverse.
//
// When the two disagree, privacy wins: it is always better to ship a report
// reading `failed for [name]` than one naming a real person.
//
// This module is PURE and dependency-free so the whole rule surface is
// unit-testable without a device (see ./scrub.test.ts, which feeds it realistic
// dirty payloads — names, emails, phone numbers, relay URLs carrying circle ids,
// message snippets — and asserts every one comes out redacted).
//
// ── THE THREE MIRRORS ────────────────────────────────────────────────────────
// The same rules are implemented three times, once per surface that can file a
// report: this file, `dunbar-desktop/lib/errorReport/scrub.js` and
// `dunbar-website/src/diagnostics-scrub.js`. They are deliberately duplicated
// rather than shared — three separate deploy units, and a privacy net should not
// be able to regress on one surface because a package bump landed on another —
// so the RULES are what must stay in step, not the code.
//
// Current state of that agreement:
//
//   - Desktop 614ff71 added the FRAME-PATH rules below (name vocabulary applied
//     to frame locations, plus {@link scrubFrameBasename}) after observing
//     `~/Library/Mail/.../Jane Smith CV.pdf` reach Sentry with the contact's
//     name intact. Its header calls that a divergence pending a port here.
//     THIS FILE IS NOW PORTED, so the two agree on the rule; desktop's note is
//     the stale one.
//   - ONE IMPLEMENTATION DIFFERENCE, because the surfaces differ: mobile applies
//     the basename rule to scheme URLs as well as to bare paths. On desktop a
//     frame location is a bare path, so its URL branch has nothing to protect;
//     on React Native the SDK's own `RewriteFrames` integration rewrites every
//     JS frame to an `app:///…` URL, which is precisely where a user file lands.
//     See {@link scrubFrameLocation}.
//   - `dunbar-website` HAS been ported, in that repo's `945b465`. The reason first
//     recorded here — that it is a static marketing site — was wrong: it is the
//     friend-update and shared-circle relay, and it handles a friend's submitted
//     name, email, phone and address. It was exposed by a third mechanism needing
//     no filesystem at all: its own frame detector accepted any line ending in a
//     `:line:col`, so a message ending in a clock time (`…at 10:30:45`) reported
//     itself, name and all, as a frame location. That surface owns its parser, so
//     it can additionally DROP non-frames outright — a strictness the clients
//     can't match, since they hand their stacks to Sentry's parser. It also has no
//     contact database, so it has no name vocabulary to consult and leans on the
//     capitalization rule instead. Those two differences are expected; any other
//     drift between the three is a bug.
// ─────────────────────────────────────────────────────────────────────────────

/** Hard cap on any single scrubbed string. Bounds both payload size and blast radius. */
const MAX_TEXT_LENGTH = 512;

/** Hard cap on a scrubbed URL, which can carry long signed tokens. */
const MAX_URL_LENGTH = 256;

/**
 * Technical vocabulary that is allowed to stay capitalized mid-sentence.
 *
 * The blanket rule below rewrites EVERY mid-sentence capitalized word as
 * `[name]`, because that is the only reliable way to catch a bare interpolated
 * first name (`failed for Jane`) — we cannot tell a person's name from any other
 * proper noun. This list buys back the words whose presence actually helps
 * diagnose a report: error classes, platform and API names, and the third-party
 * sources whose names legitimately appear in this app's error strings.
 *
 * Adding a word here is a deliberate privacy decision: it means a person whose
 * name happens to be that word would not be redacted by the capitalization rule.
 * Every entry below is a technical term, so that risk is negligible — but keep
 * ordinary given names and surnames OUT of it, forever.
 */
const TECHNICAL_WORDS = new Set<string>([
    // Error classes and JS built-ins.
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError',
    'URIError', 'AbortError', 'AggregateError', 'Object', 'Array', 'String', 'Number',
    'Boolean', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'Math', 'JSON',
    'NaN', 'Infinity', 'Function', 'Symbol', 'BigInt', 'RegExp', 'Proxy', 'Reflect',
    'Buffer', 'Blob', 'File', 'FormData', 'Headers', 'Request', 'Response', 'URL',
    'URLSearchParams', 'AbortSignal', 'AbortController', 'TextEncoder', 'TextDecoder',
    // Protocols, formats, platforms, tooling.
    'HTTP', 'HTTPS', 'TCP', 'UDP', 'DNS', 'TLS', 'SSL', 'API', 'URI', 'UUID', 'SQL',
    'SQLite', 'WAL', 'CORS', 'CSS', 'HTML', 'DOM', 'XHR', 'IPC', 'LAN', 'QR', 'OTA',
    'PII', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'OK',
    'iOS', 'macOS', 'Android', 'Apple', 'Darwin', 'Node', 'React', 'Native', 'Expo',
    'Metro', 'Hermes', 'JavaScriptCore', 'Electron', 'Chromium', 'Sentry', 'PostHog',
    'Cloudflare', 'Worker', 'Workers', 'Drizzle', 'Reanimated', 'Dunbar',
    // Named integrations whose names appear in this app's own error strings.
    'Google', 'Calendar', 'Contacts', 'Messages', 'Mail', 'WhatsApp', 'Instagram',
    'Facebook', 'LinkedIn', 'Microsoft', 'Outlook', 'iMessage', 'FaceTime', 'Maps',
    'Intelligence', 'Foundation', 'Models', 'MLX', 'Keychain', 'Bonjour', 'Wi',
    // Sentence-shaped words that commonly START an error and can also follow a
    // clause boundary, so keeping them readable is worth more than the (nil) risk.
    'Cannot', 'Could', 'Failed', 'Unable', 'Missing', 'Invalid', 'Unexpected',
    'Unknown', 'Network', 'Timeout', 'Timed', 'Aborted', 'Refused', 'Denied',
    'Permission', 'Not', 'No', 'None', 'The', 'This', 'That', 'It', 'A', 'An',
]);

/** Email addresses. Deliberately loose on the local part — over-matching is the safe direction. */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Phone numbers in the shapes this app actually handles: E.164 (`+14155550123`),
 * North-American punctuated (`(415) 555-0123`, `415-555-0123`), and plain long
 * digit runs. Runs of 7+ digits are treated as a phone number even unpunctuated,
 * which is why this must run AFTER the id/hex rules (they claim longer tokens).
 */
const PHONE_RE =
  /(?:\+\d[\d\s().-]{6,}\d)|(?:\(\d{3}\)\s?\d{3}[\s.-]?\d{4})|(?:\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b)|(?:\b\d{7,15}\b)/g;

/** RFC-4122-shaped ids (the app's person/circle/touchpoint keys and Expo update ids). */
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Long hex runs — sha digests, ed25519 keys, signatures, snapshot digests. */
const HEX_RE = /\b[0-9a-f]{16,}\b/gi;

/** Opaque high-entropy tokens (relay capability tokens, base64/base64url blobs). */
const TOKEN_RE = /\b[A-Za-z0-9_-]{24,}\b/g;

/** Anything URL-shaped, so it can be handed to {@link scrubUrl}. */
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"<>]+/gi;

/** `data:` URIs — an avatar or attachment inlined into a message is pure payload. */
const DATA_URI_RE = /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9-]+)*,[^\s)'"<>]*/gi;

/** A single-quoted, double-quoted or backticked span, captured with its delimiter. */
const QUOTED_RE = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

/**
 * A quoted span whose contents are a CODE identifier rather than data — a
 * property name, a settings key, a channel name. Must start lowercase or with
 * `_`/`$`/`@`, so an interpolated `'Jane'` is NOT spared (the capitalization is
 * the whole tell), and must contain no whitespace, so `"Jane Smith"` is not
 * either.
 */
const IDENTIFIER_QUOTED_RE = /^[a-z_$@][A-Za-z0-9_$.:/-]{0,63}$/;

/** Home-directory prefixes whose next segment is the account holder's real name. */
const HOME_DIR_RES: { re: RegExp; replacement: string }[] = [
  { re: /(\/Users\/)[^/\s'"`)]+/g, replacement: '$1[user]' },
  { re: /(\/home\/)[^/\s'"`)]+/g, replacement: '$1[user]' },
  { re: /(\/var\/mobile\/Users\/)[^/\s'"`)]+/g, replacement: '$1[user]' },
  { re: /([A-Za-z]:\\Users\\)[^\\\s'"`)]+/g, replacement: '$1[user]' },
];

/** Words after which a capitalized token is very likely an interpolated person. */
const NAME_PREPOSITIONS = 'for|of|from|to|with|by|about|on|at|as|named|called|person|contact|friend';

// The capitalization rules below are UNICODE-AWARE. JavaScript's `\b`, `\w` and
// `[A-Z]` are ASCII-only even under the `u` flag, so an accented (`José`), combining
// -mark (`Nguyễn`) or non-Latin (`Владимир`, `山田`, `محمد`) name slips straight
// through them. We therefore:
//   - start a capitalized word at `\p{Lu}` (any uppercase letter), not `[A-Z]`;
//   - continue it with letters + combining marks (`\p{L}\p{M}`), plus the same
//     apostrophes/hyphen the ASCII version allowed (and digits/underscore where the
//     ASCII version used `\w`);
//   - replace the ASCII `\b` boundaries with lookarounds over a Unicode "word" class
//     `[\p{L}\p{M}\p{N}_]`, so a token bordered by a non-ASCII letter is still bounded
//     correctly (a bare `\b` treats every non-ASCII letter as a boundary).
// Hermes (the app's engine) supports both `\p{…}` property escapes and lookbehind, so
// these run identically on device and under jest.
const NAME_WORD = '[\\p{L}\\p{M}\\p{N}_\'’-]'; // a capitalized token's tail (letters, marks, digits, apostrophes, hyphen)
const NAME_LETTER = '[\\p{L}\\p{M}\'’-]'; //       a single word's tail (letters/marks only, matching the old `[A-Za-z'’-]`)
const NAME_EDGE = '[\\p{L}\\p{M}\\p{N}_]'; //      Unicode "word" char, for the boundary lookarounds that replace `\b`

/** `failed for Jane`, `no match for Jane Smith`, `contact Bob` → `[name]`. */
const PREPOSITION_NAME_RE = new RegExp(
  `\\b(${NAME_PREPOSITIONS})\\s+(\\p{Lu}${NAME_WORD}*(?:\\s+\\p{Lu}${NAME_WORD}*)*)`,
  'gu',
);

/** Two or more consecutive capitalized words — the classic `First Last` shape. */
const CAPITALIZED_RUN_RE = new RegExp(
  `(?<!${NAME_EDGE})\\p{Lu}${NAME_WORD}*(?:\\s+\\p{Lu}${NAME_WORD}*)+(?!${NAME_EDGE})`,
  'gu',
);

/** Any single capitalized word, evaluated against {@link TECHNICAL_WORDS} and its position. */
const CAPITALIZED_WORD_RE = new RegExp(
  `(?<!${NAME_EDGE})\\p{Lu}${NAME_LETTER}*(?!${NAME_EDGE})`,
  'gu',
);

/**
 * Extra strings to destroy on sight, supplied by the host app.
 *
 * This is the scrubber's strongest single rule, because it does not guess: the
 * app knows the actual names, handles and email addresses in the local database,
 * so it can redact them by EXACT MATCH regardless of how they were interpolated
 * or capitalized. See {@link setRedactionVocabulary}.
 */
let vocabulary: string[] = [];

/** Upper bound on vocabulary entries, so a 5000-person database can't stall a report. */
const MAX_VOCABULARY = 2000;

/**
 * Register literal strings that must never appear in a report — in practice the
 * person names and handles read out of the local database once it is open.
 *
 * Every entry is matched case-insensitively as a whole word. Entries shorter
 * than 3 characters are dropped (initials would redact half of every message)
 * and the list is capped, because this runs per scrubbed string.
 *
 * Safe to call repeatedly; each call REPLACES the previous vocabulary. Passing
 * an empty list disables the rule, leaving the mechanical rules in place.
 */
export function setRedactionVocabulary(values: readonly string[]): void {
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    // Split multi-word names into their parts too: an error interpolating only a
    // first name ("failed for Jane") must still hit an exact match.
    for (const part of raw.split(/[\s,]+/)) {
      const token = part.trim();
      if (token.length < 3) continue;
      seen.add(token.toLowerCase());
      if (seen.size >= MAX_VOCABULARY) break;
    }
    if (seen.size >= MAX_VOCABULARY) break;
  }
  // Longest first, so `Jane Smith` is consumed before `Jane` can split it.
  vocabulary = [...seen].sort((a, b) => b.length - a.length);
}

/** Drop the vocabulary. Used by tests and by the opt-out path. */
export function clearRedactionVocabulary(): void {
  vocabulary = [];
}

/** Current vocabulary size — exposed so a test can assert the cap without reaching inside. */
export function redactionVocabularySize(): number {
  return vocabulary.length;
}

/** Escape a literal for embedding in a RegExp. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replace every vocabulary hit with `[name]`. Whole-word, case-insensitive, and
 * tolerant of the possessive/plural suffixes a message might append.
 */
function applyVocabulary(text: string): string {
  if (vocabulary.length === 0) return text;
  let out = text;
  for (const entry of vocabulary) {
    if (out.length === 0) break;
    // Cheap pre-check: skip building a RegExp for entries that can't match.
    if (!out.toLowerCase().includes(entry)) continue;
    // UNICODE-AWARE whole-word match. ASCII `\b` treats a non-Latin letter as a
    // boundary, so `\bjosé\b` / `\bвладимир\b` would not fence the entry correctly
    // and an accented or non-Latin name could match inside a larger word (or fail to
    // match at all). We fence with a Unicode "word" class instead. This is written
    // WITHOUT lookbehind — a leading capturing group re-inserted verbatim — so it is
    // unambiguously safe on Hermes; the trailing side is a (zero-width) lookahead.
    out = out.replace(
      new RegExp(`(^|[^\\p{L}\\p{M}\\p{N}_])(${escapeRegExp(entry)})(?![\\p{L}\\p{M}\\p{N}_])`, 'giu'),
      (_match, before: string) => `${before}[name]`,
    );
  }
  return out;
}

/**
 * Whether a path segment looks like an identifier rather than a route word.
 *
 * Used by {@link scrubUrl} to turn `/api/circle/9f2c…/members` into
 * `/api/circle/[id]/members`: the route words are the diagnostic signal, the ids
 * are the data. Errs toward calling a segment an id — a redacted route word
 * costs a little clarity, a leaked id costs the promise.
 */
function looksLikeId(segment: string): boolean {
  if (segment === '') return false;
  if (/^\d+$/.test(segment)) return true;
  if (/^[0-9a-f]{8,}$/i.test(segment)) return true;
  if (segment.length >= 16) return true;
  // Mixed case + digits in a short segment is an opaque key, not a route word.
  if (segment.length >= 8 && /\d/.test(segment) && /[a-z]/i.test(segment)) return true;
  if (segment.includes('@') || segment.includes('%40')) return true;
  return false;
}

/**
 * Rewrite the id-looking segments of a path, keeping the route words. Shared by
 * {@link scrubUrl} and the schemeless-path rule in {@link scrubText} so a relay
 * path is redacted identically whether or not it arrived with a scheme.
 */
function scrubPathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) => (looksLikeId(segment) ? '[id]' : segment))
    .join('/');
}

/**
 * A SCHEMELESS absolute path carrying at least two segments — `/api/circle/<id>/
 * members`, the exact shape this app's relay errors quote.
 *
 * {@link scrubUrl} only ever sees text {@link URL_RE} matched, and that requires a
 * `://`. So a relay path logged WITHOUT its host ("relay POST /api/circle/<id>/
 * members returned 500") reached the report with only the generic id rules
 * standing between it and the wire. Those rules do catch both id shapes this app
 * mints today — a 24-character relay id is claimed by {@link TOKEN_RE}, and a
 * local `circle_<ms>_<suffix>` id is 26 word-characters so it is claimed too —
 * but neither is caught BECAUSE it is an id in a path, and a shorter id format
 * would silently walk straight through. This closes that by shape instead.
 *
 * Deliberately NOT applied to stack frames: {@link scrubStack} keeps filenames
 * intact, and `looksLikeId` would call a long `PascalCase` component filename an
 * id. Frames are code locations, not routes.
 */
const BARE_PATH_RE = /(?:\/[A-Za-z0-9._~%@-]+){2,}/g;

/**
 * Rewrite a URL to its SHAPE: scheme, host, id-free path. The query string and
 * fragment are dropped WHOLESALE rather than scrubbed per-parameter — they are
 * where capability tokens, invite tokens and search terms live, and there is no
 * diagnostic value in any of them that justifies the risk of a missed key.
 *
 * Hosts are kept because "which relay/host failed" is often the entire finding,
 * and a host is not user data. `userinfo` (`https://user:pw@host/`) is stripped.
 */
export function scrubUrl(raw: string): string {
  const full = String(raw ?? '');
  if (full === '') return '';
  // A stack frame's `:line:col` suffix rides on the end of a bundle URL. Split it
  // off and re-attach it afterwards: it is the position a source map is matched
  // against, so losing it to the query-string rule would cost symbolication —
  // the whole reason frames are structured in the first place.
  const positioned = /^(.*?)(:\d+:\d+)$/.exec(full);
  const text = positioned ? positioned[1] : full;
  const position = positioned ? positioned[2] : '';
  if (position !== '') return `${scrubUrl(text)}${position}`;
  // Split off scheme + authority by hand: the RN/web URL parsers disagree on
  // exotic schemes (`dunbar://`, `imessage:`), and this must never throw.
  const schemeMatch = /^([a-z][a-z0-9+.-]*:\/\/)/i.exec(text);
  if (!schemeMatch) {
    // A bare path or a scheme-only URI (`mailto:`, `tel:`) — treat as a path.
    return truncate(scrubPathish(text), MAX_URL_LENGTH);
  }
  const scheme = schemeMatch[1];
  const rest = text.slice(scheme.length);
  const stop = rest.search(/[?#]/);
  const beforeQuery = stop === -1 ? rest : rest.slice(0, stop);
  const hadQuery = stop !== -1;
  const slash = beforeQuery.indexOf('/');
  const authority = slash === -1 ? beforeQuery : beforeQuery.slice(0, slash);
  const path = slash === -1 ? '' : beforeQuery.slice(slash);
  // Drop any `user:password@` prefix; keep host[:port].
  const at = authority.lastIndexOf('@');
  const host = at === -1 ? authority : authority.slice(at + 1);
  const scrubbedPath = scrubPathSegments(path);
  const query = hadQuery ? '?[redacted]' : '';
  return truncate(`${scheme}${host}${scrubbedPath}${query}`, MAX_URL_LENGTH);
}

/** Apply the home-directory rules to anything path-shaped. */
function scrubPathish(text: string): string {
  let out = text;
  for (const { re, replacement } of HOME_DIR_RES) out = out.replace(re, replacement);
  return out;
}

/** Truncate with an ellipsis marker so a reader knows the value was cut. */
function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Rewrite one capitalized word, given whether it sits at the start of a sentence.
 *
 * Sentence-initial words are spared: an error message overwhelmingly begins with
 * a real word (`Cannot read property …`, `Network request failed`), and
 * rewriting that first token would cost most of the message's readability for no
 * privacy gain — an interpolated name is virtually never the first token, and if
 * it is, the vocabulary rule is the net that catches it.
 */
function scrubCapitalizedWord(word: string, sentenceInitial: boolean): string {
  if (TECHNICAL_WORDS.has(word)) return word;
  // ALL-CAPS acronyms (ENOENT, ECONNREFUSED, EACCES) are error codes, not names.
  if (word.length >= 2 && word === word.toUpperCase()) return word;
  if (sentenceInitial) return word;
  return '[name]';
}

/**
 * Apply the capitalization rules across a whole string.
 *
 * Runs in one pass so positions stay meaningful: a word is sentence-initial when
 * only whitespace, a quote, a bracket or a clause terminator (`.`/`:`/`!`/`?`/
 * `→`) precedes it.
 */
function scrubCapitalization(text: string): string {
  // Multi-word runs first: `Jane Smith` must not be split into two decisions,
  // and a run is a strong enough signal to redact even sentence-initially.
  let out = text.replace(CAPITALIZED_RUN_RE, (run) => {
    const words = run.split(/\s+/);
    // A run made entirely of technical words is a phrase like `Google Calendar`.
    if (words.every((w) => TECHNICAL_WORDS.has(w) || w === w.toUpperCase())) return run;
    return '[name]';
  });
  // Then a name following a preposition, regardless of technical-word status:
  // `for Mail` is far more likely an interpolated person than the Mail app.
  out = out.replace(PREPOSITION_NAME_RE, (_m, prep: string) => `${prep} [name]`);
  // Finally each remaining single capitalized word, judged by position.
  out = out.replace(CAPITALIZED_WORD_RE, (word, offset: number, whole: string) => {
    // Look back past whitespace and any opening bracket/quote: `("Jane` is still
    // at the start of its clause, `circle owner Okonkwo` is not.
    const before = whole.slice(0, offset).replace(/[\s([{<"'`]*$/, '');
    const sentenceInitial = before === '' || /[.:!?;→|]$/.test(before);
    return scrubCapitalizedWord(word, sentenceInitial);
  });
  return out;
}

/**
 * Scrub one free-form string. This is the single entry point every report field
 * goes through, and the ORDER of the rules is load-bearing:
 *
 *   1. `data:` URIs and URLs first — they contain `@`, digits and hex that the
 *      later rules would otherwise chew into an unreadable smear, and their
 *      internals are handled wholesale by {@link scrubUrl}.
 *   2. Home directories next, while paths are still intact, then schemeless
 *      paths, so a relay route is redacted by SHAPE before the generic id rules
 *      get a chance to miss a short id (see {@link BARE_PATH_RE}).
 *   3. Emails before phones/ids: an address contains both digit runs and dots.
 *   4. Ids/hex/tokens before phones: they are longer and more specific, so they
 *      must claim their text first (a 32-char hex is not a phone number).
 *   5. Phones, then remaining long digit runs.
 *   6. Quoted spans — data survives inside quotes that the rules above spare.
 *   7. Vocabulary (exact known names), then capitalization heuristics last, so
 *      they only see text no earlier rule claimed.
 */
export function scrubText(raw: unknown): string {
  if (raw == null) return '';
  let out = typeof raw === 'string' ? raw : String(raw);
  if (out === '') return '';

  out = out.replace(DATA_URI_RE, '[data-uri]');
  out = out.replace(URL_RE, (url) => scrubUrl(url));
  out = scrubPathish(out);
  out = out.replace(BARE_PATH_RE, (path) => scrubPathSegments(path));
  out = out.replace(EMAIL_RE, '[email]');
  out = out.replace(UUID_RE, '[id]');
  out = out.replace(HEX_RE, '[id]');
  out = out.replace(TOKEN_RE, '[token]');
  out = out.replace(PHONE_RE, '[phone]');
  out = out.replace(/\b\d{5,}\b/g, '[num]');
  out = out.replace(QUOTED_RE, (match, quote: string, inner: string) =>
    IDENTIFIER_QUOTED_RE.test(inner) ? match : `${quote}[redacted]${quote}`,
  );
  out = applyVocabulary(out);
  out = scrubCapitalization(out);

  return truncate(out, MAX_TEXT_LENGTH);
}

/**
 * Extensions a frame location can LEGITIMATELY end in. A frame names a SCRIPT,
 * so a location outside this set was not produced by the JS engine — it came
 * from a string that merely looks like a frame, and on this app the likeliest
 * such string is a path to a file the USER chose: a picked WhatsApp export, a
 * shared `.vcf` contact card, a contact photo. Those are named after people.
 *
 * `bundle`/`jsbundle`/`hbc` are the React Native entries: a release frame reads
 * `app:///main.jsbundle` or `app:///index.android.bundle`, and a Metro dev frame
 * reads `…/index.bundle`. Keeping them here is what makes the rule inert for
 * every frame the engine actually produces.
 */
const CODE_LOCATION_RE = /\.(?:[cm]?[jt]sx?|bundle|jsbundle|hbc|json|wasm|html|css|map)$/i;

/**
 * Data files whose names are PRODUCT CONSTANTS rather than user data, so they
 * stay readable — "which database was locked" is often the whole finding, and
 * none of these names varies by person. The desktop mirror lists the macOS
 * sources it reads (`chat.db`, `Envelope Index`); this surface has only its own
 * database, so listing theirs here would be dead weight.
 */
const KNOWN_DATA_FILENAMES = new Set<string>(['dunbar.db', 'dunbar.db-wal', 'dunbar.db-shm']);

/**
 * The tail of a location that must ride along untouched when the filename is
 * dropped: {@link scrubUrl}'s `?[redacted]` marker and a `:line:col` position.
 */
const LOCATION_SUFFIX_RE = /(?:\?[^\s/]*)?(?::\d+:\d+)?$/;

/**
 * Drop the FILENAME of a frame location that is not a script, keeping the
 * directory shape.
 *
 * WHY, with a delivered event as the evidence — on the desktop, which shares
 * these rules: a report whose stack contained
 * `/Users/<me>/Library/Mail/V10/INBOX.mbox/Attachments/Jane Smith CV.pdf`
 * reached Sentry with "Jane Smith" intact. The home-directory rule had done its
 * job and the capitalization rules do not run on locations — deliberately,
 * because `ConversationSection.tsx` is a filename rather than a person. The gap
 * is that a path in this product can name a person: the phone's equivalents are
 * the document picker (`WhatsApp Chat with Jane Smith.zip`), a shared contact
 * card (`Jane Smith.vcf`) and a photo uri, all of which this app opens by path.
 *
 * The rule is shaped to be INERT in normal operation and protective in the
 * dangerous case: a real frame points at a script or a bundle and is kept whole.
 * Only a location that is not one — which the engine does not produce, so it
 * arrived from a line of a `stack` string that merely parsed like a frame —
 * loses its last segment. The DIRECTORY is kept, because "it died reading
 * something under `Documents/`" is the diagnostic value and carries no name.
 */
function scrubFrameBasename(location: string): string {
  const suffix = LOCATION_SUFFIX_RE.exec(location)?.[0] ?? '';
  const head = suffix === '' ? location : location.slice(0, -suffix.length);
  const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'));
  // No separator at all: an anonymous frame (`<anonymous>`, `[native code]`),
  // not a path. Leave it alone.
  if (cut === -1) return location;
  const base = head.slice(cut + 1);
  if (base === '' || KNOWN_DATA_FILENAMES.has(base) || CODE_LOCATION_RE.test(base)) return location;
  return `${head.slice(0, cut + 1)}[file]${suffix}`;
}

/**
 * Split a frame location whose FILENAME must survive scrubbing verbatim, into
 * `{ head, base, suffix }` — or null when there is no such filename.
 *
 * WHY THIS IS NEEDED, with a delivered failure as the evidence. {@link
 * scrubFrameBasename} decides whether a basename is one of OUR scripts and keeps
 * it — but the id rules downstream then judged the same segment again, on length
 * alone, and `looksLikeId` treats any path segment of 16+ characters as opaque.
 * `index.android.bundle` is 20, so every Android release frame arrived as
 * `app:///[id]`, while iOS's 13-character `main.jsbundle` came through intact.
 *
 * That is not cosmetic. Symbolication associates a frame with its source map by
 * matching the frame's filename against `debug_meta.images[].code_file`, and
 * `code_file` is recorded from the UNSCRUBBED frame before `beforeSend` runs. A
 * filename rewritten here no longer matches the debug image built from it, so
 * Android reports stayed minified no matter what was uploaded.
 *
 * Preserving the basename is safe precisely because {@link CODE_LOCATION_RE} is
 * the same test that already licenses keeping it: a location outside that set
 * still loses its filename to `[file]`. The two rules that never guess — the name
 * vocabulary and the email rule — are still applied to what is kept, so a
 * `Jane Smith.json` cannot ride through on the strength of its extension.
 */
function preservedFrameBasename(location: string): { head: string; base: string; suffix: string } | null {
  const suffix = LOCATION_SUFFIX_RE.exec(location)?.[0] ?? '';
  const head = suffix === '' ? location : location.slice(0, -suffix.length);
  const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'));
  if (cut === -1) return null;
  const base = head.slice(cut + 1);
  if (base === '' || !(KNOWN_DATA_FILENAMES.has(base) || CODE_LOCATION_RE.test(base))) return null;
  return { head: head.slice(0, cut + 1), base, suffix };
}

/**
 * Scrub a stack-frame location (a file path or bundle URL).
 *
 * Frames are the most valuable thing in a report and usually the least likely to
 * carry user data — they name OUR files. The obvious risks are the developer's
 * home directory on a dev build (`/Users/jane/…`) and an OTA bundle URL carrying
 * a signed query string; both are handled by {@link scrubUrl} / the home-dir
 * rules. The capitalization and quoting rules still do NOT run here, because
 * `ConversationSection.tsx` is a filename and not a person — but the two rules
 * that do not GUESS do: the name vocabulary (exact names from this database,
 * however they were interpolated) and {@link scrubFrameBasename}.
 *
 * Both branches get the basename rule, which is this file's one implementation
 * difference from the desktop mirror. `@sentry/react-native`'s `RewriteFrames`
 * integration rewrites a frame's `filename` before `beforeSend` sees it, and
 * outside Expo it does so by DROPPING THE DIRECTORY and keeping the last
 * segment: `/private/var/mobile/…/tmp/Jane Smith CV.pdf` arrives here as
 * `app:///Jane Smith CV.pdf`. A scheme is therefore not evidence that a location
 * is a script on this surface.
 *
 * Every path the reporter puts on the wire passes through this function (see
 * `sanitizeFrame` in ./sanitize.ts), so this is the chokepoint.
 */
export function scrubFrameLocation(raw: unknown): string {
  if (raw == null) return '';
  const text = typeof raw === 'string' ? raw : String(raw);
  if (text === '') return '';

  // The basename rule runs BEFORE `scrubUrl` on this branch, so it judges the
  // real filename rather than whatever the id rules have already rewritten it to.
  const scrubLocation = (value: string): string =>
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
      ? applyVocabulary(scrubUrl(scrubFrameBasename(value)))
      : truncate(
          scrubFrameBasename(applyVocabulary(scrubPathish(value).replace(EMAIL_RE, '[email]'))),
          MAX_URL_LENGTH,
        );

  // Scrub the whole location normally, then put back a filename the basename rule
  // had already licensed. Repairing AFTERWARDS rather than holding the filename
  // out of the pipeline is deliberate: everything else — the home-directory rules,
  // and above all `scrubUrl` replacing a signed OTA query string with
  // `?[redacted]` — still applies to the full location. Only the one segment
  // symbolication matches on is restored. See {@link preservedFrameBasename}.
  const scrubbed = scrubLocation(text);
  const preserved = preservedFrameBasename(text);
  if (!preserved) return scrubbed;

  const suffix = LOCATION_SUFFIX_RE.exec(scrubbed)?.[0] ?? '';
  const head = suffix === '' ? scrubbed : scrubbed.slice(0, -suffix.length);
  const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'));
  if (cut === -1) return scrubbed;

  const base = applyVocabulary(preserved.base.replace(EMAIL_RE, '[email]'));
  return truncate(`${head.slice(0, cut + 1)}${base}${suffix}`, MAX_URL_LENGTH);
}

/**
 * A line that is genuinely a stack FRAME, in the shapes this app produces:
 * V8/Node (`at fn (file:1:2)`), Hermes/JSC (`fn@file:1:2`), and bare
 * `file:line:col`. Everything else in an `error.stack` — most importantly its
 * first line, which repeats the message — is not a frame.
 *
 * The `line:col` suffix is REQUIRED for the non-`at` form, and that strictness is
 * load-bearing: an earlier version also accepted any line containing `@`, which
 * let `Error: no cadence for Jane Smith (jane@example.com)` register as a frame
 * and reach the report through the looser frame rules. A frame always ends in a
 * position; a message almost never does.
 */
const FRAME_LINE_RE = /^at\s|:\d+:\d+\)?$/;

/**
 * Scrub a whole multi-line stack string into FRAMES ONLY: cap the frame count,
 * scrub each location, and cap each line. Mirrors the desktop profiler's
 * `redactStack` rationale — an unbounded string in a report is how a diagnostics
 * feature becomes a bandwidth bug.
 *
 * Non-frame lines are DROPPED rather than scrubbed, which is a privacy decision
 * as much as a tidiness one: `error.stack` begins with `Error: <message>`, so
 * keeping that line would smuggle an unscrubbed copy of the message past
 * {@link scrubText} through a field whose rules are deliberately looser (frames
 * must keep `PascalCase` filenames readable). The message is reported on its own
 * field, already scrubbed; the frames are only worth their code locations.
 */
export function scrubStack(raw: unknown, maxFrames = 24): string {
  if (raw == null) return '';
  const text = typeof raw === 'string' ? raw : String(raw);
  if (text.trim() === '') return '';
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && FRAME_LINE_RE.test(line))
    .slice(0, maxFrames)
    .map((line) => {
      // A frame is `at fn (location:line:col)` — scrub the location, keep the
      // function name (it is code, and PascalCase component names must survive).
      const withLocations = line.replace(URL_RE, (url) => scrubUrl(url));
      // The vocabulary runs here too, as it does in the desktop mirror. The rule
      // that drops a non-script filename does NOT: it works on a location, and a
      // line is `at fn (location:line:col)`. Nothing puts a whole stack STRING on
      // the wire — the SDK hands us structured frames, each of which goes through
      // {@link scrubFrameLocation} — so the chokepoint is covered either way.
      const cleaned = applyVocabulary(scrubPathish(withLocations).replace(EMAIL_RE, '[email]'));
      return truncate(cleaned, 240);
    })
    .join('\n');
}

/**
 * Scrub an arbitrary value into something a report can carry.
 *
 * Objects are the highest-risk input — a thrown API response or a person record
 * would serialize its entire contents — so this deliberately does NOT walk them.
 * It reports the SHAPE (constructor name, array length, key count) and nothing
 * else. Only primitives are scrubbed and passed through.
 */
export function scrubValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const type = typeof value;
  if (type === 'string') return scrubText(value);
  if (type === 'number' || type === 'boolean' || type === 'bigint') {
    // A bare number is a count, a code or a timestamp — but it could equally be
    // an interpolated phone number, so long runs are still redacted.
    return scrubText(String(value));
  }
  if (type === 'symbol') return '(symbol)';
  if (type === 'function') return '(function)';
  if (Array.isArray(value)) return `(array length=${value.length})`;
  const name = (value as object).constructor?.name;
  const keys = Object.keys(value as object).length;
  return `(${typeof name === 'string' && name !== '' ? name : 'object'} keys=${keys})`;
}
