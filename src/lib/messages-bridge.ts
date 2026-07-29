import { Platform } from 'react-native';

/**
 * App-side bridge to the desktop shell's message CONTENT search (Part B / Phase 1).
 *
 * On desktop the Electron preload (`dunbar-desktop/preload-app.js`) installs
 * `window.__dunbarMessages.search(query, opts)` — an ASYNC (`ipcRenderer.invoke`) call into the main
 * process, which scopes the scan to the user's own contacts (people + Part-A contact points), decodes
 * message bodies, and returns ranked snippet hits. This mirrors the read-side global pickup used by
 * `db.ts` for the sql.js client (`Platform.OS === 'web' && !!window.__dunbar*`).
 *
 * The bridge is unavailable everywhere except the desktop web build (native app: no chat.db access;
 * plain browser export: no host bridge). `searchMessages` therefore always resolves — returning an
 * `available: false` envelope when there is no bridge — so callers never need to guard the platform.
 *
 * The PURE `splitSnippet` helper (segmenting a snippet around the matched term for emphasis) lives
 * here so it is unit-testable without a DOM.
 */

/** One message-content hit, mirroring the helper reader's output shape (`messagesSearch.js`). */
export type MessageHit = {
  personId: string;
  personName: string;
  /** The matched handle (phone/email) the message came from / to. */
  handle: string;
  /** True when the hit is in a group chat a contact participates in. */
  isGroup: boolean;
  /** The group chat's display name when present (null for 1:1 or unnamed groups). */
  chatName: string | null;
  /** A single-line snippet windowed around the first match, or null. */
  snippet: string | null;
  /** Number of query occurrences in the message (ranking signal). */
  matchCount: number;
  /** ISO-8601 UTC timestamp of the message. */
  date: string;
  /** The chat.db message ROWID (stable key). */
  messageRowId: number;
};

/** The envelope returned by the desktop bridge (and this wrapper). */
export type MessagesSearchResult = {
  /** False when the search couldn't run (no bridge, no Full Disk Access, or a driver error). */
  available: boolean;
  hits: MessageHit[];
  /**
   * Recency cursor for the NEXT (older) page: the `macSeconds` of the oldest hit in this page. Pass
   * it back as `beforeMacSeconds` to fetch deeper. Null when there are no more results to page.
   */
  nextCursor?: number | null;
  /** True when older results remain (the bounded scan filled, or more matches than the page held). */
  hasMore?: boolean;
  /** Set by main when Full Disk Access is missing (the search never touched chat.db). */
  needsFullDiskAccess?: boolean;
  /** Set when a wrong-ABI better-sqlite3 driver blocked the read (rebuild needed). */
  driverError?: string | null;
  /** Any other error message. */
  error?: string;
};

/** Options accepted by the search bridge (all optional; sensible defaults live in the helper). */
export type MessagesSearchOptions = {
  lookbackDays?: number;
  scanLimit?: number;
  limit?: number;
  /**
   * Recency cursor for lazy loading: only return hits strictly OLDER than this mac-seconds value.
   * Omit for the first page; pass a prior result's `nextCursor` to page deeper.
   */
  beforeMacSeconds?: number;
};

type MessagesBridge = {
  search: (query: string, opts?: MessagesSearchOptions) => Promise<MessagesSearchResult>;
};

/** The desktop-only global the preload installs. Absent on native and in a plain browser export. */
export function getMessagesBridge(): MessagesBridge | null {
  if (Platform.OS !== 'web') return null;
  const bridge = (globalThis as { __dunbarMessages?: MessagesBridge }).__dunbarMessages;
  return bridge && typeof bridge.search === 'function' ? bridge : null;
}

/** True when the desktop message-search bridge is present (desktop web build only). */
export function isMessagesSearchAvailable(): boolean {
  return getMessagesBridge() !== null;
}

const EMPTY_RESULT: MessagesSearchResult = { available: false, hits: [], nextCursor: null, hasMore: false };

/**
 * Run a contact-scoped message content search. Always resolves: returns an unavailable envelope when
 * there is no bridge or the query is blank, and normalizes a missing `hits` array to `[]`. Pagination
 * fields (`nextCursor` / `hasMore`) pass straight through from the desktop envelope so callers can
 * lazy-load older pages by threading `opts.beforeMacSeconds`. Any bridge rejection is caught and
 * surfaced as `{ available: false, error }`.
 */
export async function searchMessages(
  query: string,
  opts?: MessagesSearchOptions,
): Promise<MessagesSearchResult> {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return { available: true, hits: [], nextCursor: null, hasMore: false };

  const bridge = getMessagesBridge();
  if (!bridge) return EMPTY_RESULT;

  try {
    const result = await bridge.search(trimmed, opts);
    if (!result || typeof result !== 'object') return EMPTY_RESULT;
    return { ...result, hits: Array.isArray(result.hits) ? result.hits : [] };
  } catch (err) {
    return {
      available: false,
      hits: [],
      nextCursor: null,
      hasMore: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** A run of snippet text, flagged when it is the matched query term (for emphasis in the UI). */
export type SnippetSegment = { text: string; match: boolean };

/**
 * PURE: split `snippet` into alternating non-match / match segments around every case-insensitive
 * occurrence of `query`, so the UI can emphasize the matched term. Returns a single non-match segment
 * when there's no snippet or no match. Never throws on regex-special characters in the query.
 */
export function splitSnippet(snippet: string | null | undefined, query: string): SnippetSegment[] {
  const text = snippet ?? '';
  const needle = (query ?? '').trim();
  if (!text || !needle) return [{ text, match: false }];

  const segments: SnippetSegment[] = [];
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let from = 0;
  for (;;) {
    const idx = lowerText.indexOf(lowerNeedle, from);
    if (idx === -1) break;
    if (idx > from) segments.push({ text: text.slice(from, idx), match: false });
    segments.push({ text: text.slice(idx, idx + needle.length), match: true });
    from = idx + needle.length;
  }
  if (from < text.length) segments.push({ text: text.slice(from), match: false });
  return segments.length > 0 ? segments : [{ text, match: false }];
}
