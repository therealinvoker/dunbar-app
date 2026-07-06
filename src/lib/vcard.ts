/**
 * Minimal, dependency-free vCard reader (2.1 / 3.0 / 4.0) — just enough to turn
 * a contact shared out of the iOS Contacts app ("Share Contact" → a `.vcf`
 * file) into the fields Dunbar imports. Deliberately a faithful *reader*: it
 * extracts raw values only, leaving all normalization (E.164 phones, email
 * cleanup, dedupe, suppression) to the repository importer that consumes it. So
 * it's a pure, synchronous module with no I/O and no app dependencies, which
 * keeps it fully unit-testable.
 */

export type ParsedVCard = {
  /** Best display name: `FN` when present, otherwise assembled from `N`. */
  name: string;
  /** Every `TEL` value in file order, lightly cleaned (`tel:` scheme stripped). */
  phones: string[];
  /** Every `EMAIL` value in file order, trimmed + lower-cased (`mailto:` stripped). */
  emails: string[];
  /** First `ORG` component, when present. */
  org?: string;
  /** `NOTE`, unescaped, when present. */
  note?: string;
  /** A `data:` / http(s) URI for an embedded `PHOTO`, when trivially extractable. */
  photoUri?: string;
};

/** One parsed content line: property name (group + params stripped), params, raw value. */
type ContentLine = {
  name: string;
  params: Record<string, string[]>;
  value: string;
};

/** Mutable accumulator while a single `BEGIN:VCARD`…`END:VCARD` block is read. */
type Draft = {
  fn?: string;
  n?: string;
  phones: string[];
  emails: string[];
  org?: string;
  note?: string;
  photoUri?: string;
};

/**
 * Unfold per RFC 6350 line folding: a physical line that begins with a space or
 * tab is a continuation of the previous logical line (the leading whitespace is
 * dropped). Splits on CRLF, CR, or LF so exports from any platform read the same.
 */
function unfold(text: string): string[] {
  const physical = text.split(/\r\n|\r|\n/);
  const logical: string[] = [];
  for (const line of physical) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
    }
  }
  return logical;
}

/** Unescape a vCard text value: `\n`→newline, and `\,` `\;` `\\` → the literal char. */
function unescapeValue(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, ch: string) =>
    ch === 'n' || ch === 'N' ? '\n' : ch,
  );
}

/**
 * Split a structured/multi-value field on an UNescaped separator, so an escaped
 * `\;` inside a component (e.g. a company name "A\; B") is preserved. Components
 * are returned still-escaped; callers `unescapeValue` the pieces they keep.
 */
function splitUnescaped(value: string, separator: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i += 1;
      continue;
    }
    if (ch === separator) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/**
 * Parse one content line into `{ name, params, value }`. Strips a `groupN.`
 * prefix (`item1.TEL` → `TEL`), upper-cases the property + param keys/values,
 * and tolerates vCard 2.1 bare params (`TEL;HOME;CELL:…` → `TYPE=[HOME,CELL]`).
 * Returns null for a line with no `:` (blank lines, `VERSION`-only noise, etc).
 */
function parseContentLine(line: string): ContentLine | null {
  const colon = line.indexOf(':');
  if (colon === -1) return null;

  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments = head.split(';');

  let name = segments[0] ?? '';
  const dot = name.lastIndexOf('.');
  if (dot !== -1) name = name.slice(dot + 1);
  name = name.trim().toUpperCase();

  const params: Record<string, string[]> = {};
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i];
    const eq = segment.indexOf('=');
    if (eq === -1) {
      // vCard 2.1 shorthand: a bare token is a TYPE value (e.g. HOME, CELL).
      (params.TYPE ??= []).push(segment.trim().toUpperCase());
    } else {
      const key = segment.slice(0, eq).trim().toUpperCase();
      const raw = segment.slice(eq + 1);
      const values = raw.split(',').map((v) => v.trim().toUpperCase());
      (params[key] ??= []).push(...values);
    }
  }
  return { name, params, value };
}

/** Assemble a display name from a structured `N` value (`Family;Given;Additional;Prefix;Suffix`). */
function assembleStructuredName(nValue: string): string {
  const [family = '', given = '', additional = '', prefix = '', suffix = ''] = splitUnescaped(
    nValue,
    ';',
  ).map((part) => unescapeValue(part).trim());
  return [prefix, given, additional, family, suffix].filter(Boolean).join(' ').trim();
}

/**
 * Best-effort extraction of an embedded photo into a URI, when it's trivial:
 *  - vCard 4.0 `PHOTO:data:image/…` / `PHOTO:https://…` — the value is already a URI.
 *  - vCard 3.0 `PHOTO;ENCODING=b;TYPE=JPEG:<base64>` — wrap as a `data:` URI.
 * Anything else (or an empty blob) yields undefined so we never store garbage.
 */
function extractPhotoUri(line: ContentLine): string | undefined {
  const value = line.value.trim();
  if (!value) return undefined;
  if (/^(data:|https?:)/i.test(value)) return value;

  const encoding = line.params.ENCODING?.[0] ?? '';
  const isBase64 = encoding === 'B' || encoding === 'BASE64';
  if (!isBase64) return undefined;

  const base64 = value.replace(/\s+/g, '');
  if (!base64) return undefined;
  const type = (line.params.TYPE?.find((t) => t !== 'BASE64') ?? 'JPEG').toLowerCase();
  return `data:image/${type};base64,${base64}`;
}

/** Fold a single parsed content line into the current card draft. */
function applyLine(draft: Draft, line: ContentLine): void {
  switch (line.name) {
    case 'FN':
      draft.fn = unescapeValue(line.value).trim();
      break;
    case 'N':
      draft.n = assembleStructuredName(line.value);
      break;
    case 'TEL': {
      const phone = line.value.replace(/^tel:/i, '').trim();
      if (phone) draft.phones.push(phone);
      break;
    }
    case 'EMAIL': {
      const email = line.value.replace(/^mailto:/i, '').trim().toLowerCase();
      if (email) draft.emails.push(email);
      break;
    }
    case 'ORG':
      if (draft.org == null) {
        const first = unescapeValue(splitUnescaped(line.value, ';')[0] ?? '').trim();
        if (first) draft.org = first;
      }
      break;
    case 'NOTE':
      if (draft.note == null) {
        const note = unescapeValue(line.value).trim();
        if (note) draft.note = note;
      }
      break;
    case 'PHOTO':
      if (draft.photoUri == null) {
        const photo = extractPhotoUri(line);
        if (photo) draft.photoUri = photo;
      }
      break;
    default:
      break;
  }
}

/** Finalize a draft into a `ParsedVCard`, or null when it carries no usable data. */
function finalizeDraft(draft: Draft): ParsedVCard | null {
  const name = (draft.fn || draft.n || '').trim();
  if (!name && draft.phones.length === 0 && draft.emails.length === 0) return null;
  return {
    name,
    phones: draft.phones,
    emails: draft.emails,
    org: draft.org,
    note: draft.note,
    photoUri: draft.photoUri,
  };
}

/**
 * Parse every contact in a `.vcf` payload — a single file can hold multiple
 * `BEGIN:VCARD`…`END:VCARD` blocks (Contacts lets you share more than one).
 * Cards with no name, phone, or email are dropped. Never throws.
 */
export function parseVCards(text: string): ParsedVCard[] {
  if (!text || !text.trim()) return [];

  const cards: ParsedVCard[] = [];
  let draft: Draft | null = null;

  for (const raw of unfold(text)) {
    const marker = raw.trim().toUpperCase();
    if (marker === 'BEGIN:VCARD') {
      draft = { phones: [], emails: [] };
      continue;
    }
    if (marker === 'END:VCARD') {
      if (draft) {
        const card = finalizeDraft(draft);
        if (card) cards.push(card);
      }
      draft = null;
      continue;
    }
    if (!draft) continue;
    const line = parseContentLine(raw);
    if (line) applyLine(draft, line);
  }

  return cards;
}

/** Convenience: the first contact in a `.vcf` payload, or undefined when none. */
export function parseVCard(text: string): ParsedVCard | undefined {
  return parseVCards(text)[0];
}

/**
 * True when a URL points at a shared contact file (`.vcf` / `.vcard`). Used to
 * distinguish an incoming contact from the app's own `dunbar://` deep links so
 * we never intercept normal navigation. Query/fragment are ignored.
 */
export function isVCardUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const path = url.split(/[?#]/)[0].toLowerCase();
  return path.endsWith('.vcf') || path.endsWith('.vcard');
}
