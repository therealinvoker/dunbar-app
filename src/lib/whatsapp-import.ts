import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { strFromU8, unzip, type UnzipFileInfo } from 'fflate';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { importSpreadsheetPeople, type SpreadsheetPerson } from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
import { isNumericOnlyName, toE164 } from '@/lib/format';
import { rescoreInBackground } from '@/lib/scoring';

/**
 * WhatsApp "Export Chat" import.
 *
 * WhatsApp has no bulk export — the user opens a single conversation, taps the
 * contact/group name → Export Chat → Without Media, and saves a `.zip` holding a
 * plain-text `_chat.txt` transcript. The user picks that `.zip` here; it is
 * unzipped + parsed entirely on-device with a pure-JS unzipper (`fflate`), and
 * nothing is uploaded. We read only who spoke and how often (frequency + last
 * contact), never the message text — media is skipped by the unzip filter.
 *
 * A 1:1 export has exactly two senders (the user + the contact); we detect
 * "self" from the user's profile so only the *other* person is imported. Group
 * exports (>2 senders) are skipped by default, mirroring the Meta importer's
 * dyad-only rule.
 *
 * OTA-safe: `fflate` bundles into JS, `expo-document-picker` + `expo-file-system`
 * are already installed, and there is no WhatsApp API / OAuth / native module.
 */

/** Hints used to identify the exporting user among the transcript's senders. */
export type WhatsAppSelfHints = {
  /** the user's display name (from the profile / linked-contact store) */
  name?: string;
  /** the user's phone, in any format (normalized with `toE164` before matching) */
  phone?: string;
};

/** One distinct sender accumulated from the transcript. */
export type WhatsAppSender = {
  /** the sender label exactly as it appears (a saved name, or a bare number) */
  raw: string;
  /** true when the label is a bare phone number (an unsaved contact) */
  isPhone: boolean;
  /** how many messages this sender sent in the export */
  messageCount: number;
  /** epoch ms of this sender's most recent message, if any timestamp parsed */
  lastContactAt?: number;
};

/** Outcome of parsing an export, with enough info for the screen's self-chooser. */
export type WhatsAppParseResult = {
  /** every distinct sender found (self included) */
  senders: WhatsAppSender[];
  /** true when the export has >2 senders (a group chat) — skipped by default */
  isGroup: boolean;
  /** the detected self, when a profile hint matched exactly one sender */
  self?: WhatsAppSender;
  /** true for a 2-sender chat where self couldn't be determined from hints */
  needsSelfChoice: boolean;
  /** the two senders to offer in the "which of these is you?" chooser */
  candidates: WhatsAppSender[];
  /** import-ready rows for the non-self sender(s); empty when a choice is needed or it's a group */
  people: SpreadsheetPerson[];
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/** Origin label folded into `SpreadsheetPerson.source`. */
const SOURCE = 'whatsapp';

/**
 * Invisible unicode WhatsApp/iOS sprinkles onto lines: LTR/RTL marks, embedding
 * + isolate controls, and a BOM. Stripped before parsing so bracket/sender
 * detection is not thrown off by a leading, invisible character.
 */
const INVISIBLE_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\uFEFF]/g;

/** `[15/05/2024, 14:30:05] Sender: message` — iOS bracketed line header. */
const BRACKET_LINE = /^\[([^\]]+)\]\s*(.*)$/;

/**
 * `15/05/2024, 14:30 - Sender: message` — Android dash line header. Tolerated so
 * a transcript from either platform parses, though iOS `_chat.txt` is primary.
 */
const DASH_LINE =
  /^(\d{1,2}[./-]\d{1,2}[./-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[APap]\.?[Mm]\.?)?)\s+-\s+(.*)$/;

/** A header's `Sender: body` split — sender is everything up to the first colon. */
const SENDER_BODY = /^([^:]{1,100}):\s?([\s\S]*)$/;

const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Parse a WhatsApp timestamp into epoch ms, best-effort and locale-tolerant.
 *
 * Handles 12h/24h times and DD/MM vs MM/DD ordering: a first field > 12 means
 * day-first, a second field > 12 means month-first, and a genuinely ambiguous
 * pair defaults to day-first. We only need a usable Date for recency, so an
 * unparseable stamp yields `undefined` rather than throwing.
 */
export function parseWhatsAppDate(raw: string): number | undefined {
  const dateMatch = raw.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!dateMatch) return undefined;
  const a = Number(dateMatch[1]);
  const b = Number(dateMatch[2]);
  let year = Number(dateMatch[3]);
  if (year < 100) year += 2000;

  let day: number;
  let month: number;
  if (a > 12) {
    day = a;
    month = b;
  } else if (b > 12) {
    month = a;
    day = b;
  } else {
    // Ambiguous (both <= 12): default to day-first (the common iOS export locale).
    day = a;
    month = b;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;

  let hour = 0;
  let minute = 0;
  let second = 0;
  const timeMatch = raw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([APap])\.?([Mm])?\.?/);
  if (timeMatch) {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    second = timeMatch[3] ? Number(timeMatch[3]) : 0;
    const isPm = timeMatch[4].toLowerCase() === 'p';
    if (isPm && hour < 12) hour += 12;
    if (!isPm && hour === 12) hour = 0;
  } else {
    const t24 = raw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (t24) {
      hour = Number(t24[1]);
      minute = Number(t24[2]);
      second = t24[3] ? Number(t24[3]) : 0;
    }
  }
  if (hour > 23 || minute > 59 || second > 59) return undefined;

  const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Parse a raw `_chat.txt` transcript into per-sender frequency signals.
 *
 * Each message begins with a `[timestamp] Sender:` (or Android `timestamp -
 * Sender:`) header; lines without a header are continuations of the previous
 * message body and are ignored (we never read message text). Header lines with a
 * timestamp but no `Sender:` are system notices (e.g. the end-to-end-encryption
 * banner) and are skipped. Never throws — an unparseable line is simply skipped.
 */
export function parseWhatsAppTranscript(text: string): WhatsAppSender[] {
  const bySender = new Map<string, WhatsAppSender>();
  if (!text) return [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(INVISIBLE_MARKS, '').trim();
    if (!line) continue;

    const header = line.match(BRACKET_LINE) ?? line.match(DASH_LINE);
    if (!header) continue; // continuation line — belongs to the previous message

    const rest = header[2];
    const senderBody = rest.match(SENDER_BODY);
    if (!senderBody) continue; // system / notice line (no "Sender:")

    const sender = senderBody[1].trim();
    if (!sender) continue;

    const ts = parseWhatsAppDate(header[1]);
    const existing = bySender.get(sender);
    if (existing) {
      existing.messageCount += 1;
      if (ts !== undefined && (existing.lastContactAt === undefined || ts > existing.lastContactAt)) {
        existing.lastContactAt = ts;
      }
    } else {
      bySender.set(sender, {
        raw: sender,
        isPhone: isNumericOnlyName(sender),
        messageCount: 1,
        lastContactAt: ts,
      });
    }
  }

  return [...bySender.values()];
}

/**
 * Find the exporting user among the senders using their profile hints: a bare-
 * number sender matches on `toE164`, a saved-name sender on a normalized name.
 * Returns the single matching sender, or `undefined` when none (or ambiguously
 * more than one) match — so the caller can fall back to asking the user.
 */
export function matchSelf(
  senders: WhatsAppSender[],
  hints: WhatsAppSelfHints,
): WhatsAppSender | undefined {
  const hintName = hints.name ? normName(hints.name) : '';
  const hintPhone = hints.phone ? toE164(hints.phone) : '';
  const matches = senders.filter((s) => {
    if (s.isPhone) return !!hintPhone && toE164(s.raw) === hintPhone;
    return !!hintName && normName(s.raw) === hintName;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Turn senders into import-ready rows, excluding the given self label. A bare-
 * number sender carries an E.164 `phone` (unsaved contact); a saved-name sender
 * carries just its `name`. Both keep `messageCount` + `lastContactAt`.
 */
export function sendersToRows(
  senders: WhatsAppSender[],
  selfRaw?: string,
): SpreadsheetPerson[] {
  return senders
    .filter((s) => s.raw !== selfRaw)
    .map((s) => ({
      name: s.raw,
      phone: s.isPhone ? toE164(s.raw) || undefined : undefined,
      messageCount: s.messageCount > 0 ? s.messageCount : undefined,
      lastContactAt: s.lastContactAt,
      source: SOURCE,
    }));
}

/**
 * Parse an export end-to-end: accumulate senders, classify group vs 1:1, detect
 * self, and emit rows for the non-self sender(s).
 *
 * - >2 senders → `isGroup` (rows empty; the screen shows a skip notice).
 * - 2 senders → detect self from hints; if undetermined, `needsSelfChoice` with
 *   both `candidates` so the screen can ask "which of these is you?".
 * - 1 sender → imported unless it *is* self (a chat where only the user spoke).
 */
export function parseWhatsAppExport(
  text: string,
  hints: WhatsAppSelfHints = {},
): WhatsAppParseResult {
  const senders = parseWhatsAppTranscript(text);

  if (senders.length > 2) {
    return { senders, isGroup: true, needsSelfChoice: false, candidates: [], people: [] };
  }

  const self = matchSelf(senders, hints);

  if (senders.length === 2 && !self) {
    return {
      senders,
      isGroup: false,
      needsSelfChoice: true,
      candidates: senders,
      people: [],
    };
  }

  return {
    senders,
    isGroup: false,
    self,
    needsSelfChoice: false,
    candidates: [],
    people: sendersToRows(senders, self?.raw),
  };
}

/**
 * Unzip a picked WhatsApp export and return the `_chat.txt` transcript text.
 * The filter keeps ONLY `_chat.txt` (at the archive root or nested), so media is
 * never decompressed — bounded memory + time. Returns `null` when no transcript
 * is present.
 */
export async function extractChatTranscript(bytes: Uint8Array): Promise<string | null> {
  const isChatTxt = (name: string) => /(^|\/)_chat\.txt$/i.test(name);
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(bytes, { filter: (file: UnzipFileInfo) => isChatTxt(file.name) }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
  const entry = Object.entries(files).find(([path]) => isChatTxt(path));
  return entry ? strFromU8(entry[1]) : null;
}

// --- Progress store (off the UI thread, mirrors meta-import / calendar-sync) ---

export type WhatsAppImportStatus = 'idle' | 'running' | 'done' | 'error';

export type WhatsAppImportState = {
  status: WhatsAppImportStatus;
  /** 0..1 across read → unzip → parse → import */
  fraction: number;
  /** new people created */
  imported: number;
  /** existing people whose signals changed */
  updated: number;
  error?: string;
};

const INITIAL: WhatsAppImportState = {
  status: 'idle',
  fraction: 0,
  imported: 0,
  updated: 0,
};

let state: WhatsAppImportState = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function patch(next: Partial<WhatsAppImportState>) {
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

/**
 * Ask the screen to resolve which candidate is "self". Returns the chosen sender,
 * or `null` if the user backs out. Kept as a callback so the chooser UI lives in
 * the screen and the parser stays pure/testable.
 */
export type ChooseSelf = (candidates: WhatsAppSender[]) => Promise<WhatsAppSender | null>;

/**
 * Pick + import a WhatsApp export. Reads + unzips the picked `.zip`, parses the
 * transcript, resolves self (asking `chooseSelf` when a 2-person chat is
 * ambiguous), and folds the non-self sender(s) through the shared
 * {@link importSpreadsheetPeople}. Publishes progress through the store so the
 * helper screen shows a spinner + percentage and a result summary.
 */
export function startWhatsAppImport(opts: {
  selfHints: WhatsAppSelfHints;
  chooseSelf: ChooseSelf;
}): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL, status: 'running', fraction: 0.05 });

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
      patch({ fraction: 0.2 });
      const bytes = await new File(picked.assets[0].uri).bytes();
      patch({ fraction: 0.4 });
      const text = await extractChatTranscript(bytes);
      if (!text) {
        patch({ status: 'error', error: "Couldn't find a chat in that export" });
        return;
      }
      patch({ fraction: 0.6 });
      const parsed = parseWhatsAppExport(text, opts.selfHints);
      if (parsed.isGroup) {
        patch({
          status: 'error',
          error: `That's a group chat (${parsed.senders.length} people). Export a one-to-one chat instead.`,
        });
        return;
      }

      let rows = parsed.people;
      if (parsed.needsSelfChoice) {
        const chosen = await opts.chooseSelf(parsed.candidates);
        if (!chosen) {
          patch({ ...INITIAL });
          return;
        }
        rows = sendersToRows(parsed.senders, chosen.raw);
      }
      if (rows.length === 0) {
        patch({ status: 'error', error: 'No one to import from that chat' });
        return;
      }

      patch({ fraction: 0.8 });
      const { added, updated } = await importSpreadsheetPeople(rows);
      patch({ status: 'done', fraction: 1, imported: added, updated });
      if (added > 0 || updated > 0) {
        rescoreInBackground();
        void notifyImportComplete('whatsapp', { added, updated });
      }
    } catch {
      patch({ status: 'error', error: "Couldn't read that file" });
    }
  })();
}

/** Reset the store back to idle (e.g. after showing an error). */
export function resetWhatsAppImport(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL });
}

/** Subscribe to WhatsApp-import progress from any component. */
export function useWhatsAppImport(): WhatsAppImportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
