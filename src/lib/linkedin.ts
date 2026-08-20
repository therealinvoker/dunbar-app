// Shared, pure LinkedIn helpers for the app side (storage + matching + the profile link / timeline badge).
//
// `normalizeLinkedinUrl` MUST stay byte-identical to the desktop importer's copy
// (dunbar-desktop/lib/linkedinImport.js): the desktop matches connection/message profile URLs against
// the value the app stored in people.linkedin_url, so any drift between the two would silently break
// URL attribution. It's intentionally duplicated (a tiny pure helper) because the two repos share no
// runtime module.

/**
 * Canonicalize a LinkedIn profile URL so the same person's URL — however it was written — collapses to
 * ONE comparable key. Rules: lowercase; strip the scheme; strip the query + fragment; reduce the host
 * to a bare `linkedin.com` (dropping `www.` and any locale subdomain like `ca.` / `uk.`); strip a
 * trailing slash; keep the `/in/<slug>` (or `/pub/...`) path. Returns '' for a blank/nullish input.
 * The stored form is exactly this normalized string, so a re-open link is simply `https://www.<stored>`.
 */
export function normalizeLinkedinUrl(url: string | null | undefined): string {
  const raw = String(url == null ? '' : url).trim();
  if (!raw) return '';
  let s = raw.toLowerCase();
  s = s.replace(/^https?:\/\//, '');
  s = s.split('#')[0].split('?')[0];
  const slash = s.indexOf('/');
  let host = slash === -1 ? s : s.slice(0, slash);
  let path = slash === -1 ? '' : s.slice(slash);
  if (/(^|\.)linkedin\.com$/.test(host)) host = 'linkedin.com';
  path = path.replace(/\/+$/, '');
  if (!host && !path) return '';
  return host ? `${host}${path}` : path.replace(/^\/+/, '');
}

/**
 * Turn a normalized LinkedIn URL (or any stored value) into an openable https link. Adds the scheme +
 * `www.` when the value is a bare `linkedin.com/...` key; passes an already-absolute http(s) URL
 * through unchanged. Returns '' when there's nothing to open.
 */
export function linkedinProfileHref(stored: string | null | undefined): string {
  const raw = String(stored == null ? '' : stored).trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const norm = normalizeLinkedinUrl(raw);
  if (!norm) return '';
  return norm.startsWith('linkedin.com') ? `https://www.${norm}` : `https://${norm}`;
}

/** Suffix tokens dropped from a name before keying (generational + common credentials). */
const NAME_SUFFIXES = new Set([
  'jr', 'jnr', 'sr', 'snr', 'ii', 'iii', 'iv', 'v',
  'phd', 'md', 'mba', 'pmp', 'esq', 'cpa', 'jd', 'dds', 'rn', 'pe', 'msc', 'bsc', 'ba', 'ma',
]);

/**
 * Curated nickname → canonical first-name map (SMALL + explicit, no fuzzy matching). Kept byte-identical
 * to the desktop importer's NICKNAMES so both sides key names the same way. Applied to the FIRST name
 * only; the last name must still match exactly (it's keyed verbatim).
 */
const NICKNAMES: Record<string, string> = {
  bob: 'robert', bobby: 'robert', rob: 'robert', robbie: 'robert',
  bill: 'william', billy: 'william', will: 'william', willie: 'william',
  mike: 'michael', mikey: 'michael', mick: 'michael',
  jim: 'james', jimmy: 'james', jamie: 'james',
  tom: 'thomas', tommy: 'thomas',
  dick: 'richard', rick: 'richard', rich: 'richard', richie: 'richard',
  dave: 'david', davey: 'david',
  chris: 'christopher',
  steve: 'stephen', stevie: 'stephen',
  joe: 'joseph', joey: 'joseph',
  dan: 'daniel', danny: 'daniel',
  tony: 'anthony',
  ed: 'edward', eddie: 'edward', ted: 'edward', teddy: 'edward',
  ben: 'benjamin', benny: 'benjamin',
  sam: 'samuel', sammy: 'samuel',
  nick: 'nicholas',
  alex: 'alexander',
  andy: 'andrew', drew: 'andrew',
  matt: 'matthew',
  greg: 'gregory',
  jeff: 'jeffrey',
  ken: 'kenneth', kenny: 'kenneth',
  ron: 'ronald', ronnie: 'ronald',
  don: 'donald', donnie: 'donald',
  kate: 'katherine', katie: 'katherine', kathy: 'katherine', kat: 'katherine',
  liz: 'elizabeth', lizzie: 'elizabeth', beth: 'elizabeth', betty: 'elizabeth',
  sue: 'susan', suzie: 'susan', suzy: 'susan',
  jen: 'jennifer', jenny: 'jennifer',
  becky: 'rebecca',
  abby: 'abigail',
  cindy: 'cynthia',
  deb: 'deborah', debbie: 'deborah',
  maggie: 'margaret', meg: 'margaret', peggy: 'margaret',
  trish: 'patricia', patty: 'patricia',
  pat: 'patrick',
};

/**
 * Fold a name to a lowercase match form: NFKD, Latin diacritics removed, punctuation → spaces.
 *
 * The character class keeps any Unicode LETTER, not just `a-z`. `[^a-z0-9\s]` did not mean
 * "punctuation", it meant "not an ASCII letter", so it blanked every Cyrillic, CJK, Arabic, Greek
 * and Hebrew character. A wholly non-Latin name folded to `''` and keyed as `''`, and a MIXED name
 * was worse than empty: "Anna Иванова" lost its surname and keyed as the single token `anna`,
 * colliding with every unrelated "Anna" in the graph. Keeping the letters fixes both — the same
 * Unicode-class convention `src/lib/format.ts` uses for `NAME_EDGE_JUNK_RE`.
 *
 * Latin accents were already handled and still are: NFKD splits "é" into `e` + U+0301 and the
 * combining-mark strip removes the mark, so "José" folds to `jose` and matches "Jose". Marks
 * OUTSIDE that Latin range are kept rather than blanked, because for Devanagari, Arabic and
 * similar scripts a combining mark is part of the word, not an accent on it — but a token left
 * holding ONLY marks (a stray variation selector U+FE0F trailing an emoji) is dropped, so
 * "Fabien ROCHETTE ✅️" keys on `fabien`/`rochette` and not on invisible debris.
 *
 * MUST stay byte-identical to the desktop importer's copy in `dunbar-desktop/lib/linkedinImport.js`;
 * both suites pin the shared vectors in {@link linkedinNameKey}'s tests.
 */
function foldName(raw: string | null | undefined): string {
  return String(raw == null ? '' : raw)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => /[\p{L}\p{N}]/u.test(t))
    .join(' ');
}

/** Folded name tokens with suffix tokens (Jr/Sr/III/PhD/MBA…) removed. */
function nameTokens(raw: string | null | undefined): string[] {
  const folded = foldName(raw);
  if (!folded) return [];
  return folded.split(' ').filter((t) => t && !NAME_SUFFIXES.has(t));
}

/**
 * Stable equivalence key: `<canonicalFirst>\u0000<last>` for a multi-token name (first name
 * canonicalized through {@link NICKNAMES}, last name kept verbatim so it must match exactly), or the
 * single token for a one-word name. Returns '' when there's no usable name. Byte-identical to the
 * desktop importer's `linkedinNameKey`.
 *
 * What an EMPTY key means, because it decides whether emptying a name is a bug: the key feeds the
 * desktop importer's Phase-3 unique-name tier (`buildUniqueNameIndex`), which skips falsy keys
 * outright. So '' means "this person can never be matched by name" — they are reachable only by
 * email or profile URL. That is the correct answer for a BLANK name and the wrong one for a name
 * that is merely not written in Latin script, which is why the fold no longer empties those.
 */
export function linkedinNameKey(raw: string | null | undefined): string {
  const tokens = nameTokens(raw);
  if (tokens.length === 0) return '';
  if (tokens.length === 1) return tokens[0];
  const first = NICKNAMES[tokens[0]] || tokens[0];
  const last = tokens[tokens.length - 1];
  return `${first}\u0000${last}`;
}

/** The `touchpoints.channel` marker the desktop LinkedIn importer writes. */
export const LINKEDIN_TOUCHPOINT_CHANNEL = 'linkedin';
/** The `touchpoints.source` marker the desktop LinkedIn importer writes. */
export const LINKEDIN_TOUCHPOINT_SOURCE = 'linkedin-import';
/** The badge text a LinkedIn touchpoint carries in the timeline (mirrors the Calendar tag). */
export const LINKEDIN_TOUCHPOINT_TAG = 'LinkedIn';

/**
 * Is this touchpoint one of the desktop LinkedIn importer's message rows? Matches EITHER marker
 * (`channel:'linkedin'` / `source:'linkedin-import'`) so a build or type drift on one column still
 * resolves — the importer always writes both, but the two travel through separate sync paths.
 */
export function isLinkedinTouchpoint(t: {
  channel?: string | null;
  source?: string | null;
}): boolean {
  return (
    String(t.channel ?? '') === LINKEDIN_TOUCHPOINT_CHANNEL ||
    String(t.source ?? '') === LINKEDIN_TOUCHPOINT_SOURCE
  );
}
