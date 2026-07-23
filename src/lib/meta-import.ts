import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { strFromU8, unzip, type UnzipFileInfo } from 'fflate';
import { Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

import { importSpreadsheetPeople, type SpreadsheetPerson } from '@/data/repository';
import { notifyImportComplete, type ImportSource } from '@/lib/circle-resort';
import { rescoreInBackground } from '@/lib/scoring';

/**
 * Meta "Download Your Information" archive import (Instagram + Facebook/Messenger).
 *
 * The user exports their own data from Meta as a JSON `.zip` and picks it here.
 * Everything is unzipped + parsed on-device with a pure-JS unzipper (`fflate`);
 * nothing is uploaded. We only read direct-message threads (frequency + last
 * contact, never message text) and — for Facebook archives — the friends list
 * (names only). Media inside the archive is skipped by the unzip filter.
 *
 * OTA-safe: `fflate` bundles into JS, `expo-document-picker` + `expo-file-system`
 * are already installed, and there is no Meta API / OAuth / native module.
 */

/** Which archive the user is importing — drives the DM `source` label. */
export type MetaTarget = 'instagram' | 'facebook';

/** Origin label folded into `SpreadsheetPerson.source` (mirrors iMessage import). */
export type MetaSource = 'instagram' | 'messenger' | 'facebook';

/** A single Meta DM message row (only the fields we read). */
export type MetaMessage = {
  sender_name?: string;
  timestamp_ms?: number;
};

/** A Meta thread as stored in `message_N.json` (participants + messages). */
export type MetaThread = {
  participants?: { name?: string }[];
  messages?: MetaMessage[];
};

/** One decoded `message_N.json`, keyed by its path inside the archive. */
export type MetaThreadFile = {
  path: string;
  thread: MetaThread;
};

/** A person extracted from the archive, before folding into the DB. */
export type MetaPerson = {
  name: string;
  messageCount: number;
  lastContactAt?: number;
  source: MetaSource;
};

export type MetaImportResult = {
  /** user dismissed the picker */
  canceled?: boolean;
  /** new people created */
  count: number;
  /** existing people whose signals changed */
  updated?: number;
  /** human-readable failure reason */
  error?: string;
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * DM `message_N.json` under `messages/(inbox|archived_threads)/<thread>/`, with an
 * optional `your_instagram_activity/` (or any) prefix. Requires exactly one path
 * segment for the thread folder so nested media (`.../photos/x.jpg`) never matches.
 */
const DM_RE = /(^|\/)messages\/(inbox|archived_threads)\/[^/]+\/message_\d+\.json$/;

/** Facebook friends list (names only). */
const FRIENDS_RE = /(^|\/)friends_and_followers\/friends\.json$/;

/**
 * HTML variants of the same files. Meta's DEFAULT "Download Your Information" export is HTML, not
 * JSON, so we accept `message_N.html` / `friends.html` too. HTML parsing is best-effort/brittle (see
 * {@link parseHtmlThread}); callers surface a "re-request JSON" warning when an HTML archive is used.
 */
const DM_HTML_RE = /(^|\/)messages\/(inbox|archived_threads)\/[^/]+\/message_\d+\.html$/;
const FRIENDS_HTML_RE = /(^|\/)friends_and_followers\/friends\.html$/;

/** Which serialization an archive used, so the UI can warn on HTML (Meta's default, best-effort). */
export type MetaFormat = 'json' | 'html';

/** Only extract DM thread files (JSON or HTML) + friends list; skip everything else (media, etc.). */
function unzipFilter(file: UnzipFileInfo): boolean {
  const n = file.name;
  return DM_RE.test(n) || FRIENDS_RE.test(n) || DM_HTML_RE.test(n) || FRIENDS_HTML_RE.test(n);
}

/**
 * Detect an archive's format from its paths. JSON is preferred (structured, reliable); HTML is
 * Meta's default and parsed best-effort. Both present → JSON silently.
 */
export function detectArchiveFormat(paths: string[]): MetaFormat {
  let html = false;
  for (const p of paths) {
    if (DM_RE.test(p) || FRIENDS_RE.test(p)) return 'json';
    if (DM_HTML_RE.test(p) || FRIENDS_HTML_RE.test(p)) html = true;
  }
  return html ? 'html' : 'json';
}

/**
 * Repair Meta's classic mojibake: it double-encodes UTF-8 text as latin1, so a
 * name like "José" arrives as "JosÃ©". Reinterpret each char code as a raw byte
 * and decode those bytes as UTF-8. Guarded to strings whose char codes are all
 * ≤ 0xFF (i.e. plausibly latin1-reinterpreted bytes); anything already carrying
 * real multi-byte Unicode is left untouched. Pure ASCII round-trips unchanged.
 */
export function fixMojibake(s: string): string {
  if (!s) return s;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0xff) return s;
  }
  try {
    return strFromU8(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}

/** Strip a `message_N.json`/`message_N.html` filename to get the thread folder key. */
function threadFolder(path: string): string {
  return path.replace(/\/message_\d+\.(json|html)$/, '');
}

type MergedThread = {
  participants: string[];
  messageCount: number;
  lastContactAt: number;
};

/**
 * Group `message_N.json` files by thread folder, merging multi-batch threads
 * (`message_1.json`, `message_2.json`, …) into one, and decoding every
 * participant name via {@link fixMojibake}. Participants are read from whichever
 * batch carries them (Meta repeats them in each batch).
 */
function mergeThreads(files: MetaThreadFile[]): MergedThread[] {
  const byFolder = new Map<string, MergedThread>();
  for (const { path, thread } of files) {
    const key = threadFolder(path);
    let merged = byFolder.get(key);
    if (!merged) {
      merged = { participants: [], messageCount: 0, lastContactAt: 0 };
      byFolder.set(key, merged);
    }
    const names = (thread.participants ?? [])
      .map((p) => (typeof p?.name === 'string' ? fixMojibake(p.name) : ''))
      .filter(Boolean);
    if (names.length > merged.participants.length) merged.participants = names;
    for (const m of thread.messages ?? []) {
      merged.messageCount += 1;
      if (typeof m.timestamp_ms === 'number' && m.timestamp_ms > merged.lastContactAt) {
        merged.lastContactAt = m.timestamp_ms;
      }
    }
  }
  return [...byFolder.values()];
}

/**
 * Detect the archive owner ("self"): the participant present in EVERY thread.
 * When no single name spans all threads (e.g. a thread the owner left), fall
 * back to the most frequent participant across threads. Returns `undefined`
 * only when there are no participants at all.
 */
export function detectSelf(threads: { participants: string[] }[]): string | undefined {
  const counts = new Map<string, number>();
  for (const t of threads) {
    for (const name of new Set(t.participants)) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return undefined;
  const total = threads.length;
  const inAll = [...counts.entries()].filter(([, c]) => c === total).map(([n]) => n);
  if (inAll.length === 1) return inAll[0];
  let best: string | undefined;
  let bestCount = -1;
  for (const [name, c] of counts) {
    if (c > bestCount) {
      best = name;
      bestCount = c;
    }
  }
  return best;
}

/**
 * Parse a Meta DM inbox into per-person frequency signals.
 *
 * - Multi-batch threads are merged (see {@link mergeThreads}).
 * - Self is detected + subtracted so we only emit the *other* participant.
 * - Only dyads (exactly two participants) are kept; group chats are excluded
 *   because a group can't be attributed to a single relationship.
 * - Names are mojibake-repaired.
 *
 * Emits one entry per dyad; duplicate people across inbox + archived_threads are
 * folded later by {@link combineAndDedupe}.
 */
export function parseInbox(files: MetaThreadFile[], source: MetaSource): MetaPerson[] {
  const threads = mergeThreads(files);
  const self = detectSelf(threads);
  const people: MetaPerson[] = [];
  for (const t of threads) {
    if (t.participants.length !== 2) continue;
    const others = t.participants.filter((n) => n !== self);
    // Exactly one non-self participant = a clean dyad. If self wasn't among the
    // two (detection fell back and missed this thread), skip rather than guess.
    if (others.length !== 1) continue;
    people.push({
      name: others[0],
      messageCount: t.messageCount,
      lastContactAt: t.lastContactAt > 0 ? t.lastContactAt : undefined,
      source,
    });
  }
  return people;
}

/**
 * Parse a Facebook `friends.json` into name-only people. Tolerates the documented
 * `{ friends: [{ name, timestamp }] }` shape as well as a bare array root.
 */
export function parseFacebookFriends(json: unknown): MetaPerson[] {
  const list = Array.isArray(json)
    ? json
    : Array.isArray((json as { friends?: unknown })?.friends)
      ? (json as { friends: unknown[] }).friends
      : [];
  const people: MetaPerson[] = [];
  for (const entry of list) {
    const name = (entry as { name?: unknown })?.name;
    if (typeof name === 'string' && name.trim()) {
      people.push({ name: fixMojibake(name), messageCount: 0, source: 'facebook' });
    }
  }
  return people;
}

// ── HTML parsing (best-effort / brittle) ─────────────────────────────────────
//
// Meta's DEFAULT export is HTML with OBFUSCATED, VERSIONED CSS classes and LOCALIZED date strings,
// so we avoid brittle exact-class selectors. Instead we work structurally: pull leaf elements + their
// (obfuscated) class, detect timestamps by text pattern, identify the sender class by anchoring on
// the <title> (the dyad's other participant), and fall back to a repetition-ratio heuristic. It's
// best-effort by nature — a future layout change can still break it, which is WHY JSON stays
// preferred and HTML use triggers a "re-request JSON" warning.

/** Decode the handful of HTML entities Meta emits (numeric + the common named ones). */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const MONTH_RE =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|janv|f[eé]vr|mars|avr|mai|juin|juil|ao[uû]t|d[eé]c)\b/i;

/** Permissive "looks like a date/time" detector, so a message footer is recognized even when its
 * localized date string won't `Date.parse`. Used to separate date footers from sender/content. */
export function isDateLike(s: string): boolean {
  if (!s) return false;
  if (/\d{1,2}:\d{2}/.test(s)) return true;
  if (MONTH_RE.test(s)) return true;
  if (/\b\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}\b/.test(s)) return true;
  return false;
}

/** Best-effort parse of a Meta HTML timestamp → epoch ms, or undefined (message still counted). */
export function parseMetaHtmlDate(s: string): number | undefined {
  if (!s) return undefined;
  const direct = Date.parse(s);
  if (!Number.isNaN(direct)) return direct;
  const norm = s
    .replace(/[\u202f\u00a0]/g, ' ') // narrow / non-breaking spaces before AM/PM
    .replace(/(\d)\s*(am|pm)\b/i, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  const parsed = Date.parse(norm);
  return Number.isNaN(parsed) ? undefined : parsed;
}

type HtmlLeaf = { cls: string; text: string };

/** Extract leaf elements (`<div|span|td|a|h1-6>text</tag>`, no nested tags) as { cls, text }. */
export function htmlLeafElements(html: string): HtmlLeaf[] {
  const out: HtmlLeaf[] = [];
  const re = /<(div|span|td|a|h[1-6])\b([^>]*)>([^<]*)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const text = decodeEntities(m[3]).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const clsMatch = /class\s*=\s*"([^"]*)"/i.exec(m[2]);
    out.push({ cls: clsMatch ? clsMatch[1] : '', text });
  }
  return out;
}

/** A person-name-ish string: has a letter, reasonable length, no sentence punctuation. */
function looksLikeName(s: string): boolean {
  return s.length >= 1 && s.length <= 60 && /\p{L}/u.test(s) && !/[?!]/.test(s);
}

export type ParsedHtmlThread = { participants: string[]; messageCount: number; timestamps: number[] };

/**
 * Parse ONE Meta message HTML file → { participants (RAW; mojibake fixed downstream), messageCount,
 * timestamps }. The sender class is found by matching the <title> (dyad's other participant, picking
 * the highest-count match so a one-off header can't win), else the name-like class with the strongest
 * repetition. Every message has a date footer, so the (broad) date-leaf count is the message counter.
 */
export function parseHtmlThread(html: string): ParsedHtmlThread {
  const titleMatch = /<title>([^<]*)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const leaves = htmlLeafElements(html);
  const dateLeaves = leaves.filter((l) => isDateLike(l.text));
  const nonDate = leaves.filter((l) => !isDateLike(l.text));

  const timestamps: number[] = [];
  for (const l of dateLeaves) {
    const ms = parseMetaHtmlDate(l.text);
    if (typeof ms === 'number') timestamps.push(ms);
  }

  const byClass = new Map<string, { count: number; texts: Set<string> }>();
  for (const l of nonDate) {
    let g = byClass.get(l.cls);
    if (!g) {
      g = { count: 0, texts: new Set() };
      byClass.set(l.cls, g);
    }
    g.count += 1;
    g.texts.add(l.text);
  }

  let senderClass: string | undefined;
  if (title) {
    let best = -1;
    for (const [cls, g] of byClass) {
      if (g.texts.has(title) && g.count > best) {
        best = g.count;
        senderClass = cls;
      }
    }
  }
  if (senderClass === undefined) {
    let bestScore = 0;
    for (const [cls, g] of byClass) {
      if (![...g.texts].every(looksLikeName)) continue;
      const score = g.count / g.texts.size;
      if (score > bestScore) {
        bestScore = score;
        senderClass = cls;
      }
    }
  }

  const senderLeaves = senderClass !== undefined ? nonDate.filter((l) => l.cls === senderClass) : [];
  const participantSet = new Set(senderLeaves.map((l) => l.text));
  if (participantSet.size === 0 && title) participantSet.add(title);

  const messageCount = dateLeaves.length > 0 ? dateLeaves.length : senderLeaves.length;
  return { participants: [...participantSet], messageCount, timestamps };
}

/** Convert a parsed HTML thread into the SAME `{ path, thread }` shape a JSON file yields, so it
 * flows through the identical {@link mergeThreads}/{@link parseInbox} pipeline. */
function htmlThreadToFile(path: string, parsed: ParsedHtmlThread): MetaThreadFile {
  const messages: MetaMessage[] = parsed.timestamps.map((timestamp_ms) => ({ timestamp_ms }));
  const untimed = Math.max(0, parsed.messageCount - parsed.timestamps.length);
  for (let i = 0; i < untimed; i += 1) messages.push({});
  return {
    path,
    thread: { participants: parsed.participants.map((name) => ({ name })), messages },
  };
}

/** Parse a Facebook `friends.html` into name-only people (mojibake repaired), mirroring
 * {@link parseFacebookFriends}. Best-effort: friend names are the most-repeated non-date leaf class. */
export function parseFacebookFriendsHtml(html: string): MetaPerson[] {
  const leaves = htmlLeafElements(html).filter((l) => !isDateLike(l.text) && looksLikeName(l.text));
  const byClass = new Map<string, string[]>();
  for (const l of leaves) {
    const arr = byClass.get(l.cls) ?? [];
    arr.push(l.text);
    byClass.set(l.cls, arr);
  }
  let names: string[] = [];
  for (const arr of byClass.values()) {
    if (arr.length > names.length) names = arr;
  }
  return names.map((name) => ({ name: fixMojibake(name), messageCount: 0, source: 'facebook' }));
}

const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Combine people from every parsed source and dedupe by normalized name: sum
 * message counts, keep the newest last-contact, and prefer a message-bearing
 * source label over a name-only "facebook" friend. Returns rows shaped for the
 * shared {@link importSpreadsheetPeople}.
 */
export function combineAndDedupe(groups: MetaPerson[][]): SpreadsheetPerson[] {
  const byName = new Map<string, MetaPerson>();
  for (const group of groups) {
    for (const p of group) {
      const key = normName(p.name);
      if (!key) continue;
      const existing = byName.get(key);
      if (!existing) {
        byName.set(key, { ...p });
        continue;
      }
      existing.messageCount += p.messageCount;
      if ((p.lastContactAt ?? 0) > (existing.lastContactAt ?? 0)) {
        existing.lastContactAt = p.lastContactAt;
      }
      // A message source (instagram/messenger) is a stronger label than a
      // name-only facebook friend; keep the richer one.
      if (existing.source === 'facebook' && p.source !== 'facebook') {
        existing.source = p.source;
        existing.name = p.name;
      }
    }
  }
  return [...byName.values()].map((p) => ({
    name: p.name,
    messageCount: p.messageCount > 0 ? p.messageCount : undefined,
    lastContactAt: p.lastContactAt,
    source: p.source,
  }));
}

// --- Progress store (off the UI thread, mirrors calendar-sync / scoring) ---

export type MetaImportStatus = 'idle' | 'running' | 'done' | 'error';

export type MetaImportState = {
  status: MetaImportStatus;
  /** which row is importing, so the UI can attach progress to it */
  target: MetaTarget | null;
  /** 0..1 across read → unzip → parse → import */
  fraction: number;
  /** new people created */
  imported: number;
  /** existing people whose signals changed */
  updated: number;
  /** which serialization the finished import read (HTML → show the "re-request JSON" warning) */
  format?: MetaFormat;
  error?: string;
};

const INITIAL: MetaImportState = {
  status: 'idle',
  target: null,
  fraction: 0,
  imported: 0,
  updated: 0,
  format: undefined,
};

let state: MetaImportState = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function patch(next: Partial<MetaImportState>) {
  state = { ...state, ...next };
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot() {
  return state;
}

/** Let the UI paint between bounded phases so large archives don't freeze it. */
const yieldToUi = () => new Promise((res) => setTimeout(res, 0));

/**
 * Read a picked Meta archive: unzip (filtered), decode + parse DM threads and
 * (for Facebook) the friends list, publishing coarse progress as it goes.
 * Returns the deduped, import-ready rows. Pure of DB writes — the caller folds
 * them via {@link importSpreadsheetPeople}.
 */
export async function readArchive(
  bytes: Uint8Array,
  target: MetaTarget,
  onProgress: (f: number) => void,
): Promise<{ rows: SpreadsheetPerson[]; format: MetaFormat }> {
  onProgress(0.15);
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(bytes, { filter: unzipFilter }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
  onProgress(0.55);

  const inboxSource: MetaSource = target === 'instagram' ? 'instagram' : 'messenger';
  // JSON is preferred; only HTML (Meta's default) triggers the "re-request JSON" warning.
  const format = detectArchiveFormat(Object.keys(files));
  const threadFiles: MetaThreadFile[] = [];
  const friendGroups: MetaPerson[][] = [];

  const entries = Object.entries(files);
  let done = 0;
  for (const [path, data] of entries) {
    try {
      if (format === 'json') {
        if (!DM_RE.test(path) && !FRIENDS_RE.test(path)) continue; // ignore HTML twins if both exist
        const json = JSON.parse(strFromU8(data));
        if (FRIENDS_RE.test(path)) friendGroups.push(parseFacebookFriends(json));
        else threadFiles.push({ path, thread: json as MetaThread });
      } else {
        const html = strFromU8(data);
        if (FRIENDS_HTML_RE.test(path)) friendGroups.push(parseFacebookFriendsHtml(html));
        else if (DM_HTML_RE.test(path)) threadFiles.push(htmlThreadToFile(path, parseHtmlThread(html)));
      }
    } catch {
      // Skip an unreadable / malformed entry rather than failing the whole import.
    }
    done += 1;
    if (done % 25 === 0) {
      onProgress(0.55 + 0.3 * (done / entries.length));
      await yieldToUi();
    }
  }

  onProgress(0.85);
  const inbox = parseInbox(threadFiles, inboxSource);
  return { rows: combineAndDedupe([inbox, ...friendGroups]), format };
}

/**
 * The transient confirmation shown when a Meta import finishes. HTML archives (Meta's default) add a
 * non-blocking "re-request JSON" nudge; JSON imports show only the plain success text (no warning).
 */
export function metaImportToast(state: {
  imported: number;
  updated: number;
  format?: MetaFormat;
}): string {
  const total = state.imported + state.updated;
  const base = total > 0 ? `Sorted ${total} people from your messages` : 'Import complete';
  return state.format === 'html'
    ? `${base}. HTML archives may have issues — for best results, re-request with JSON format.`
    : base;
}

/**
 * Pick + import a Meta archive off the press handler. Publishes progress through
 * the store so the connect row shows a spinner + percentage and the JS thread
 * stays responsive while a large `.zip` is unzipped and parsed.
 */
export function startMetaImport(target: MetaTarget): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL, status: 'running', target, fraction: 0.05 });

  void (async () => {
    if (!isNative) {
      patch({ status: 'error', error: 'Not available on this device' });
      return;
    }
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/zip', 'public.zip', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets?.length) {
        patch({ ...INITIAL });
        return;
      }
      const bytes = await new File(picked.assets[0].uri).bytes();
      const { rows, format } = await readArchive(bytes, target, (f) => patch({ fraction: f }));
      if (rows.length === 0) {
        patch({ status: 'error', error: 'No messages or friends found in that file' });
        return;
      }
      const { added, updated } = await importSpreadsheetPeople(rows);
      patch({ status: 'done', fraction: 1, imported: added, updated, format });
      if (added > 0 || updated > 0) {
        rescoreInBackground();
        // Track Instagram as its own source so an IG import lands the import-history
        // row as "Instagram" AND is seen as a new source relative to Facebook/Messenger
        // ('meta') — which surfaces the re-sort prompt. Facebook/Messenger stays 'meta'.
        const importSource: ImportSource = target === 'instagram' ? 'instagram' : 'meta';
        void notifyImportComplete(importSource, { added, updated });
      }
    } catch {
      patch({ status: 'error', error: "Couldn't read that file" });
    }
  })();
}

/** Reset the store back to idle (e.g. after showing an error). */
export function resetMetaImport(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL });
}

/** Subscribe to Meta-import progress from any component. */
export function useMetaImport(): MetaImportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
