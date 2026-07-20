import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { strFromU8, unzip, type UnzipFileInfo } from 'fflate';
import { Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

import { importSpreadsheetPeople, type SpreadsheetPerson } from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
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

/** Only extract DM thread JSON + friends.json; skip everything else (media, etc.). */
function unzipFilter(file: UnzipFileInfo): boolean {
  return DM_RE.test(file.name) || FRIENDS_RE.test(file.name);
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

/** Strip a `message_N.json` filename to get the thread folder key. */
function threadFolder(path: string): string {
  return path.replace(/\/message_\d+\.json$/, '');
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
  error?: string;
};

const INITIAL: MetaImportState = {
  status: 'idle',
  target: null,
  fraction: 0,
  imported: 0,
  updated: 0,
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
async function readArchive(
  bytes: Uint8Array,
  target: MetaTarget,
  onProgress: (f: number) => void,
): Promise<SpreadsheetPerson[]> {
  onProgress(0.15);
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(bytes, { filter: unzipFilter }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
  onProgress(0.55);

  const inboxSource: MetaSource = target === 'instagram' ? 'instagram' : 'messenger';
  const threadFiles: MetaThreadFile[] = [];
  const friendGroups: MetaPerson[][] = [];

  const entries = Object.entries(files);
  let done = 0;
  for (const [path, data] of entries) {
    try {
      const json = JSON.parse(strFromU8(data));
      if (FRIENDS_RE.test(path)) {
        friendGroups.push(parseFacebookFriends(json));
      } else {
        threadFiles.push({ path, thread: json as MetaThread });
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
  return combineAndDedupe([inbox, ...friendGroups]);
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
      const rows = await readArchive(bytes, target, (f) => patch({ fraction: f }));
      if (rows.length === 0) {
        patch({ status: 'error', error: 'No messages or friends found in that file' });
        return;
      }
      const { added, updated } = await importSpreadsheetPeople(rows);
      patch({ status: 'done', fraction: 1, imported: added, updated });
      if (added > 0 || updated > 0) {
        rescoreInBackground();
        void notifyImportComplete('meta');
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
