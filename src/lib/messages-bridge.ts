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
  /**
   * The chat.db chat ROWID this hit belongs to. Threaded into the friend card so it can "zero in" on
   * the EXACT clicked conversation via {@link getThread}.
   */
  chatId: number;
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
  /** Mac-absolute seconds of the message — seeds the deep-link scan in {@link getThread}. */
  macSeconds: number;
  /** The chat.db message ROWID (stable key). */
  messageRowId: number;
};

/**
 * An inline MEDIA attachment on a {@link ThreadItem} — a photo, or a looping video standing in for an
 * animated GIF. Carries a displayable `url` (a CSP-safe `data:` URI or a file/https URL the host can
 * load) plus optional `alt` text and intrinsic pixel size hints (used to preserve aspect ratio in a
 * bounded frame).
 *
 * Media that can't be rendered still arrives as its placeholder in the message `text` (WhatsApp's
 * "[Voice message]", "[Document]"), and a real video keeps its "[Video]" label alongside the poster
 * frame it renders — a still can't say that there is something to play.
 *
 * The name is historical: this was images-only before WhatsApp media was wired in.
 */
export type ThreadImageAttachment = {
  /** A displayable media source: a CSP-safe `data:` URI or a file/https URL the host can load. */
  url: string;
  /**
   * What `url` points at. Absent/`'image'` is a still. `'video'` is a silent, looping clip — WhatsApp
   * transcodes every GIF to MP4, so this is the only way an animated GIF can be delivered.
   */
  kind?: 'image' | 'video';
  /** First-frame still for a `'video'`, shown until it plays (and if autoplay is refused). */
  poster?: string;
  /**
   * True when `url` is a 48–140px thumbnail standing in for an original that isn't on this Mac —
   * WhatsApp prunes older media and keeps only the thumb. Render it compactly: upscaling a postage
   * stamp to full bubble width looks broken.
   */
  lowRes?: boolean;
  /** Alt text for screen readers; a generic "Photo" label is used when absent. */
  alt?: string;
  /**
   * Intrinsic pixel width, used with `height` to preserve aspect ratio in the bounded frame. Absent
   * for `'video'`, whose true size comes from the MP4 header (its poster is square-cropped and would
   * report the wrong ratio).
   */
  width?: number;
  /** Intrinsic pixel height, used with `width` to preserve aspect ratio in the bounded frame. */
  height?: number;
};

/**
 * A contact card (`.vcf`) someone shared in the conversation, rendered as a chip in the bubble.
 *
 * Carries only the shared person's NAME, read from the attachment's transfer name — the card's own
 * fields are deliberately not surfaced here. A shared card frequently describes a THIRD PARTY (a friend
 * passing along their brother's details), so the conversation view names who was shared and stops
 * there; deciding whether those details belong to anyone in Dunbar is the vCard sweep's job, under its
 * own identity checks.
 */
export type ThreadContactCard = {
  /** The shared person's display name; '' when the card was transferred without a usable name. */
  name: string;
};

/** One item in a person's combined Messages + WhatsApp conversation timeline (`messagesThread.js`). */
export type ThreadItem = {
  /** Stable id `"<source>:<rowid>"` — also the highlight/scroll target when it is the focus. */
  id: string;
  /** Which app the message came from — drives the per-row source badge/logo. */
  source: 'messages' | 'whatsapp';
  /** The source's message ROWID. */
  messageRowId: number;
  /** The readable body (WhatsApp media rows carry a placeholder like "[Photo]"). */
  text: string;
  /** True when the user sent it (right-aligned bubble), false when the friend sent it. */
  isFromMe: boolean;
  /** Mac-absolute seconds (sort key + older-page cursor). */
  macSeconds: number;
  /** ISO-8601 UTC timestamp. */
  date: string;
  /** True when the message belongs to a GROUP chat (drives the group header + sender label). */
  isGroup?: boolean;
  /** The source chat/session id the message belongs to. */
  chatId?: number | null;
  /** The group's display name / subject (group rows only; may be null for an unnamed group). */
  chatName?: string | null;
  /** Who sent a group message (group + inbound only; null for the user's own and 1:1 rows). */
  senderName?: string | null;
  /**
   * Inline IMAGE attachments to render in the bubble (photos in the conversation). Absent/empty for
   * a text-only message. See {@link ThreadImageAttachment}.
   */
  attachments?: ThreadImageAttachment[];
  /**
   * Contact cards shared in this message. Absent/empty for an ordinary message. A message carrying
   * ONLY a card has empty `text` — see {@link ThreadContactCard}.
   */
  contactCards?: ThreadContactCard[];
};

/** The envelope returned by the thread bridge (and the {@link getThread} wrapper). */
export type MessagesThreadResult = {
  /** False when the thread couldn't be read (no bridge, no Full Disk Access, or a driver error). */
  available: boolean;
  /** The merged, ascending (oldest→newest) conversation page. */
  items: ThreadItem[];
  /** Recency cursor for the NEXT (older) page — pass back as `beforeMacSeconds`. Null when exhausted. */
  nextCursor?: number | null;
  /** True when older items remain to page in on scroll-up. */
  hasMore?: boolean;
  /** False when WhatsApp was unavailable/unreadable (the section shows Messages only). */
  whatsappAvailable?: boolean;
  /** False when WhatsApp GROUP threads couldn't be resolved (1:1 WhatsApp may still be shown). */
  whatsappGroupsAvailable?: boolean;
  /** The id of the deep-linked message to highlight + scroll to, when one was requested + found. */
  focusId?: string | null;
  /** Set by main when Full Disk Access is missing. */
  needsFullDiskAccess?: boolean;
  /** Set when a wrong-ABI better-sqlite3 driver blocked the read. */
  driverError?: string | null;
  /** Any other error message. */
  error?: string;
};

/** Params accepted by the thread bridge. Only `personId` (+ `handle`) is required for a normal open. */
export type MessagesThreadParams = {
  /** The person whose conversation to load. */
  personId: string;
  /** A handle (phone/email) fallback used when the person can't be resolved from the app DB contacts. */
  handle?: string;
  /** Exact clicked chat ROWID (deep-link): zero in on THIS thread. Also loads an iMessage GROUP. */
  chatId?: number;
  /** WhatsApp GROUP session JID — load that group's whole thread (no iMessage side). */
  whatsappGroupJid?: string;
  /** Clicked message ROWID (deep-link): highlight + scroll to it. */
  aroundMessageRowId?: number;
  /** Clicked message mac-seconds (deep-link): seeds the scan so the message + its history load. */
  aroundMacSeconds?: number;
  /** Recency cursor for older-page (scroll-up) paging. */
  beforeMacSeconds?: number;
  /** Timeline items per page. */
  limit?: number;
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

/**
 * Which app a thread's newest message arrived on. Lets a reply default to the medium the conversation
 * is actually happening in, instead of assuming SMS for someone you only ever WhatsApp.
 */
export type DirectionChannel = 'messages' | 'whatsapp';

/** One person's latest-message direction, for the Today unified inbox's "unread" partition. */
export type RecentDirection = {
  personId: string;
  /** ms timestamp of that person's most recent message. */
  lastMessageAt: number;
  /** True when the user sent the most recent message; false ⇒ INBOUND (they messaged last). */
  isFromMe: boolean;
  /**
   * True ⇒ genuinely UNREAD, mirroring the Messages blue dot (and the WhatsApp badge): the latest
   * message is inbound AND still unread. Distinct from `!isFromMe`, which is merely "they messaged
   * last" — an inbound message you've already read is NOT unread. Absent on older bridges ⇒ read.
   *
   * Across channels this is the OR of both: an unread WhatsApp message still counts even when a more
   * recent iMessage on the same card has been read.
   */
  unread?: boolean;
  /**
   * The channel `lastMessageAt`/`isFromMe` came from — whichever of Messages/WhatsApp is NEWER for
   * this person. Absent on older desktop builds (pre-WhatsApp merge) ⇒ treat as 'messages'.
   */
  channel?: DirectionChannel;
};

/**
 * One recent 1:1 Messages or WhatsApp thread whose participant number/email isn't a saved contact yet
 * — what lets the Today inbox "mirror" both apps and file a person you just messaged from an unsaved
 * number. Deduped across channels by the helper, so the same number never arrives twice.
 */
export type UnmatchedThread = {
  /** The raw handle — a phone (any format) or an email — to file the new contact under. */
  handle: string;
  /**
   * The display name resolved for this handle (macOS Contacts for Messages, the WhatsApp profile name
   * for WhatsApp), or null/absent when neither could name it (an unknown number, shortcode, or
   * business). This is the AUTO-FILE gate, not a display gate: every unsaved thread is surfaced so the
   * inbox mirrors both apps, but only a NAMED one may be filed as a contact — a nameless one renders
   * as its formatted number with an "Add contact" action instead.
   */
  name?: string | null;
  /**
   * A name the counterpart introduced THEMSELVES with in the thread (e.g. a "-Dan Levitan" sign-off),
   * detected by the desktop reader for threads nothing else could `name`. Advisory ONLY: the inbox
   * SUGGESTS adding them under it (title + "Add contact" prefill) but never auto-files — the user
   * confirms or dismisses. Absent on older desktop builds, or null when no self-introduction was found.
   */
  suggestedName?: string | null;
  /**
   * True ⇒ this handle is already in macOS Contacts (an existing SOURCE could name it), so it is NOT a
   * genuinely new person even if Dunbar has no card for it yet. Derived from the Contacts resolver
   * ALONE — a WhatsApp profile name does not set it. Drives intake: an already-known handle is filed
   * into Network, never the "New" circle. Absent on older desktop builds ⇒ treat as false.
   */
  inContacts?: boolean;
  /** ms timestamp of that thread's most recent message. */
  lastMessageAt: number;
  /**
   * ms timestamp of that thread's EARLIEST message across all channels (the relationship's true first
   * contact), unbounded by the recency window. Lets intake distinguish a brand-new conversation from a
   * long relationship that merely resurfaced. Absent on older desktop builds ⇒ unknown (possibly new).
   */
  firstMessageAt?: number;
  /** True when the user sent the most recent message. */
  isFromMe: boolean;
  /** True ⇒ latest message is inbound and unread (Messages blue dot / WhatsApp badge). */
  unread?: boolean;
  /** The channel this thread's newest message arrived on. Absent on older builds ⇒ 'messages'. */
  channel?: DirectionChannel;
};

/**
 * One recent GROUP thread (Messages or WhatsApp) with something UNREAD, folded across both apps by the
 * helper (`mergeGroupThreads`). A group has no `Person` behind it — it's surfaced so the Today inbox
 * mirrors the unread group activity both apps show, exactly as {@link UnmatchedThread} does for 1:1s.
 * Unread-only by design: the stores hold hundreds of ambient groups, so a group earns a row only when
 * it has something you haven't read.
 */
export type GroupThread = {
  /** Stable identity: the iMessage chat GUID, or the WhatsApp group JID. Also the React key seed. */
  id: string;
  /**
   * The chat.db chat ROWID (iMessage groups only) — the in-app reader loads the group thread by this
   * via {@link getThread}. Absent for WhatsApp groups, which load by their JID (`id`) instead.
   */
  chatId?: number;
  /** Which app the group lives in — drives the source tag on the row. */
  channel: DirectionChannel;
  /** The group's display name, or a participant-derived title for an unnamed group. */
  name: string;
  /** True when `name` is the user's own group title (false ⇒ a derived title we must never persist). */
  named: boolean;
  /** How many people are in the group (iMessage only; 0 when unknown, e.g. WhatsApp). */
  participantCount: number;
  /** ms timestamp of the group's most recent message — the recency sort key. */
  lastMessageAt: number;
  /** True when the user sent the most recent message (for a "You: …" preview prefix). */
  isFromMe: boolean;
  /** Always true here (the helper only emits unread groups) — drives the blue dot. */
  unread: boolean;
  /** Last-message preview, when readable. */
  snippet: string;
};

/** The envelope returned by the recent-directions bridge (and the {@link getRecentDirections} wrapper). */
export type RecentDirectionsResult = {
  /** False when the batch couldn't be read (no bridge, no Full Disk Access, or a driver error). */
  available: boolean;
  /** Latest-message direction for each person that had a readable thread (others are simply absent). */
  directions: RecentDirection[];
  /** Recent 1:1 threads with NO saved contact yet, keyed by raw handle (absent on older desktop builds). */
  unmatched?: UnmatchedThread[];
  /** Recent UNREAD group threads across Messages + WhatsApp (absent on older desktop builds). */
  groups?: GroupThread[];
  /** Set by main when Full Disk Access is missing. */
  needsFullDiskAccess?: boolean;
  /** Set when a wrong-ABI better-sqlite3 driver blocked the read. */
  driverError?: string | null;
  /** Any other error message. */
  error?: string;
};

/** Result of asking the host to surface a group thread in its native app. */
export type OpenGroupResult = { ok: boolean; channel?: DirectionChannel; error?: string };

/** Result of asking the host to reset our macOS Automation (Apple Events) permission. */
export type ResetAutomationResult = { ok: boolean; bundleId?: string; error?: string };

type MessagesBridge = {
  search: (query: string, opts?: MessagesSearchOptions) => Promise<MessagesSearchResult>;
  /** Optional: older desktop builds may not expose it, so callers must guard before use. */
  getThread?: (params: MessagesThreadParams) => Promise<MessagesThreadResult>;
  /** Optional: only newer desktop builds expose it, so callers must guard before use. */
  recentDirections?: (params: { personIds: string[] }) => Promise<RecentDirectionsResult>;
  /**
   * Optional: newer desktop builds PUSH the latest recentDirections scan (the same snapshot the dock
   * badge is computed from) whenever main refreshes it. Lets the inbox update live without its own poll.
   * Returns an unsubscribe. Absent on native and older desktop builds — callers must guard.
   */
  onRecentDirections?: (callback: (payload: RecentDirectionsResult) => void) => () => void;
  /** Optional: only newer desktop builds expose it (bring a group's native app to the foreground). */
  openGroup?: (params: { channel: DirectionChannel }) => Promise<OpenGroupResult>;
  /** Optional: only newer desktop builds expose it (reset our Apple Events grant → re-arm the OS prompt). */
  resetAutomationPermission?: () => Promise<ResetAutomationResult>;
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

/** True when the desktop thread bridge is present (desktop web build with a `getThread`-capable host). */
export function isMessagesThreadAvailable(): boolean {
  const bridge = getMessagesBridge();
  return !!bridge && typeof bridge.getThread === 'function';
}

const EMPTY_THREAD: MessagesThreadResult = {
  available: false,
  items: [],
  nextCursor: null,
  hasMore: false,
  whatsappAvailable: false,
  focusId: null,
};

/**
 * Fetch one bounded page of a person's combined Messages + WhatsApp conversation. Always resolves:
 * returns an unavailable envelope (with `items: []`) when there is no bridge, and normalizes a missing
 * `items` array to `[]`. Pagination (`nextCursor` / `hasMore`), the WhatsApp-availability flag, and the
 * deep-link `focusId` pass straight through from the desktop envelope. Any bridge rejection is caught
 * and surfaced as `{ available: false, error }` so the Conversation section never throws.
 */
export async function getThread(params: MessagesThreadParams): Promise<MessagesThreadResult> {
  const bridge = getMessagesBridge();
  if (!bridge || typeof bridge.getThread !== 'function') return EMPTY_THREAD;

  try {
    const result = await bridge.getThread(params);
    if (!result || typeof result !== 'object') return EMPTY_THREAD;
    return { ...result, items: Array.isArray(result.items) ? result.items : [] };
  } catch (err) {
    return {
      available: false,
      items: [],
      nextCursor: null,
      hasMore: false,
      whatsappAvailable: false,
      focusId: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** True when the desktop recent-directions bridge is present (newer desktop web build only). */
export function isRecentDirectionsAvailable(): boolean {
  const bridge = getMessagesBridge();
  return !!bridge && typeof bridge.recentDirections === 'function';
}

/**
 * True when the desktop PUSHES recent-directions updates, so the inbox can subscribe instead of polling.
 * Absent on native and on older desktop builds (which only expose the pull `recentDirections`).
 */
export function isRecentDirectionsPushAvailable(): boolean {
  const bridge = getMessagesBridge();
  return !!bridge && typeof bridge.onRecentDirections === 'function';
}

/**
 * Subscribe to main-pushed recentDirections snapshots (the SAME envelope {@link getRecentDirections}
 * returns). Returns an unsubscribe — a no-op when the host doesn't support the push (native / older
 * desktop), so callers can wire it unconditionally and keep a poll fallback gated on
 * {@link isRecentDirectionsPushAvailable}. Arrays are normalized defensively before the callback runs.
 */
export function subscribeRecentDirections(
  callback: (result: RecentDirectionsResult) => void,
): () => void {
  const bridge = getMessagesBridge();
  if (!bridge || typeof bridge.onRecentDirections !== 'function') return () => {};
  try {
    return bridge.onRecentDirections((payload) => {
      const r = (payload && typeof payload === 'object' ? payload : {}) as Partial<RecentDirectionsResult>;
      callback({
        ...r,
        available: r.available !== false,
        directions: Array.isArray(r.directions) ? r.directions : [],
        unmatched: Array.isArray(r.unmatched) ? r.unmatched : [],
        groups: Array.isArray(r.groups) ? r.groups : [],
      } as RecentDirectionsResult);
    });
  } catch {
    return () => {};
  }
}

/** True when the host can surface a group thread in its native app (newer desktop web build only). */
export function isOpenGroupAvailable(): boolean {
  const bridge = getMessagesBridge();
  return !!bridge && typeof bridge.openGroup === 'function';
}

/**
 * Ask the desktop host to bring a group thread's native app (Messages / WhatsApp) to the foreground.
 * We can't deep-link to a specific group — WhatsApp has no group URL and Messages no scriptable
 * open-by-guid — so this is the reliable "take me to this group" for a tapped group row. Always
 * resolves: an unavailable envelope when there's no bridge, and any rejection surfaced as `ok: false`.
 */
export async function openGroupThread(channel: DirectionChannel): Promise<OpenGroupResult> {
  const bridge = getMessagesBridge();
  if (!bridge || typeof bridge.openGroup !== 'function') return { ok: false, error: 'unavailable' };
  try {
    const result = await bridge.openGroup({ channel });
    return result && typeof result === 'object' ? result : { ok: false, error: 'bad-result' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** True when the host can reset our Automation permission (newer desktop web build only). */
export function isResetAutomationAvailable(): boolean {
  const bridge = getMessagesBridge();
  return !!bridge && typeof bridge.resetAutomationPermission === 'function';
}

/**
 * Ask the desktop host to reset THIS app's macOS Automation (Apple Events) permission for Messages, so
 * the next background send re-triggers the native permission prompt. This recovers a STUCK deny (macOS
 * never re-prompts on its own once the user has declined) from inside the app — the pre-permission
 * primer calls it on "Continue" before re-attempting the send. Always resolves: an unavailable envelope
 * off-desktop / on an older build, and any rejection surfaced as `ok:false`.
 */
export async function resetAutomationPermission(): Promise<ResetAutomationResult> {
  const bridge = getMessagesBridge();
  if (!bridge || typeof bridge.resetAutomationPermission !== 'function') {
    return { ok: false, error: 'unavailable' };
  }
  try {
    const result = await bridge.resetAutomationPermission();
    return result && typeof result === 'object' ? result : { ok: false, error: 'bad-result' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const EMPTY_DIRECTIONS: RecentDirectionsResult = { available: false, directions: [] };

/**
 * Fetch the latest-message DIRECTION for a BOUNDED set of people, so the Today unified inbox can lead
 * with "unread" (they messaged last) conversations. Always resolves: returns an unavailable envelope
 * (with `directions: []`) when there is no bridge, the build is too old to expose it, or `personIds`
 * is empty — so callers never guard the platform and just treat an absent entry as "direction
 * unknown" (not unread). Normalizes a missing `directions` array to `[]`. Any bridge rejection is
 * caught and surfaced as `{ available: false, error }`.
 */
export async function getRecentDirections(personIds: string[]): Promise<RecentDirectionsResult> {
  const ids = Array.isArray(personIds) ? personIds.filter((id) => typeof id === 'string' && id) : [];
  if (ids.length === 0) return { available: true, directions: [] };

  const bridge = getMessagesBridge();
  if (!bridge || typeof bridge.recentDirections !== 'function') return EMPTY_DIRECTIONS;

  try {
    const result = await bridge.recentDirections({ personIds: ids });
    if (!result || typeof result !== 'object') return EMPTY_DIRECTIONS;
    return {
      ...result,
      directions: Array.isArray(result.directions) ? result.directions : [],
      unmatched: Array.isArray(result.unmatched) ? result.unmatched : [],
      groups: Array.isArray(result.groups) ? result.groups : [],
    };
  } catch (err) {
    return {
      available: false,
      directions: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// Mirrors the helper's HAS_ALNUM gate: a token carrying at least one letter/number is a real term; a
// punctuation-only run (a lone "+" in `joel + canada`, "-", "!!!", …) is a separator the user typed
// and is dropped, so it never becomes a phantom content term the conversation-level AND would demand.
const HAS_ALNUM = /[\p{L}\p{N}]/u;

/**
 * PURE: split a raw query into search TERMS — mirrors the desktop helper's tokenizer so the overlay's
 * contact matching and snippet emphasis use the SAME term set as the message search. Whitespace-split,
 * lowercased, empties dropped, deduped (first-seen order), with "double-quoted phrases" kept as a
 * single literal term. Punctuation-only tokens (no letter/number, e.g. a lone "+" in `joel + canada`)
 * are dropped so the query tokenizes exactly like `joel canada`.
 */
export function tokenizeQuery(query: string | null | undefined): string[] {
  if (typeof query !== 'string') return [];
  const terms: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query)) !== null) {
    const raw = (m[1] !== undefined ? m[1] : m[2]).trim().toLowerCase();
    if (raw && HAS_ALNUM.test(raw)) terms.push(raw);
  }
  return Array.from(new Set(terms));
}

/** A run of snippet text, flagged when it is a matched query term (for emphasis in the UI). */
export type SnippetSegment = { text: string; match: boolean };

/**
 * PURE: split `snippet` into alternating non-match / match segments around every case-insensitive
 * occurrence of ANY term in `terms`, so the UI can emphasize each matched (content) term. At every
 * position the EARLIEST-starting term wins, so overlapping terms never double-emphasize. Returns a
 * single non-match segment when there's no snippet or no terms. Never throws on special characters.
 */
export function splitSnippetTerms(
  snippet: string | null | undefined,
  terms: readonly string[],
): SnippetSegment[] {
  const text = snippet ?? '';
  const needles = Array.from(
    new Set(
      (terms ?? [])
        .map((t) => (typeof t === 'string' ? t.trim().toLowerCase() : ''))
        .filter(Boolean),
    ),
  );
  if (!text || needles.length === 0) return [{ text, match: false }];

  const segments: SnippetSegment[] = [];
  const lowerText = text.toLowerCase();
  let from = 0;
  while (from < text.length) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const needle of needles) {
      const idx = lowerText.indexOf(needle, from);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestLen = needle.length;
      }
    }
    if (bestIdx === -1) break;
    if (bestIdx > from) segments.push({ text: text.slice(from, bestIdx), match: false });
    segments.push({ text: text.slice(bestIdx, bestIdx + bestLen), match: true });
    from = bestIdx + bestLen;
  }
  if (from < text.length) segments.push({ text: text.slice(from), match: false });
  return segments.length > 0 ? segments : [{ text, match: false }];
}

/**
 * PURE: single-term convenience wrapper over {@link splitSnippetTerms} — segments `snippet` around
 * every occurrence of one `query` term. Preserved for callers/tests that emphasize a single term.
 */
export function splitSnippet(snippet: string | null | undefined, query: string): SnippetSegment[] {
  return splitSnippetTerms(snippet, [query ?? '']);
}
