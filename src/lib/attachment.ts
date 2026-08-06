import { Directory, File, Paths } from 'expo-file-system';

import type { SendMode } from '@/lib/broadcast';

/** Whether an attachment is a still image or a movie. Drives copy + previews. */
export type AttachmentKind = 'image' | 'video';

/** The subset of an `ImagePicker` asset the composers need. */
export type PickedMedia = {
  uri: string;
  mimeType?: string;
  fileName?: string | null;
  /**
   * The picker's `type` narrowed to what we attach. Only a HINT: it decides the
   * fallback mime when neither the picker mime nor any extension identifies the
   * file, so a type-less video pick can't silently become `image/jpeg`.
   */
  kind?: AttachmentKind;
};

/** @deprecated Use {@link PickedMedia}; kept for the single-person composer. */
export type PickedImage = PickedMedia;

/** A send-ready attachment: a stable `file://` uri with a matching mime + filename. */
export type PreparedAttachment = {
  uri: string;
  mimeType: string;
  filename: string;
  kind: AttachmentKind;
  /** Size of the stored copy in bytes; `undefined` when the fs can't report it. */
  size?: number;
};

/** Persistent subfolder (never auto-purged like the cache dir) for picked media. */
const ATTACHMENT_DIR = 'broadcast-attachments';

/** Fallback mime per kind, used only when nothing else identifies the file. */
const DEFAULT_MIME: Record<AttachmentKind, string> = {
  image: 'image/jpeg',
  video: 'video/mp4',
};

/** File extension → canonical mime type (images and videos). */
const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  '3gp': 'video/3gpp',
  webm: 'video/webm',
};

/** Canonical mime type → the extension we store the file under. */
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/quicktime': 'mov',
  'video/3gpp': '3gp',
  'video/webm': 'webm',
};

/** Fold common non-canonical mime spellings onto the canonical one we support. */
const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'video/mpeg4': 'video/mp4',
  'video/x-quicktime': 'video/quicktime',
  'video/mov': 'video/quicktime',
};

/** The kind a canonical mime type belongs to. */
function kindOfMime(mime: string): AttachmentKind {
  return mime.startsWith('video/') ? 'video' : 'image';
}

/** The extension of a path or filename, lower-cased, without the dot; `null` if none. */
function extensionOf(path: string | null | undefined): string | null {
  if (!path) return null;
  const clean = path.split(/[?#]/)[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

/** A recognized, canonical mime type from a raw mime string, else `null`. */
function canonicalMime(mime: string | null | undefined): string | null {
  if (!mime) return null;
  const lower = mime.toLowerCase().trim();
  const normalized = MIME_ALIASES[lower] ?? lower;
  return EXT_BY_MIME[normalized] ? normalized : null;
}

/** A filesystem-safe base name (no extension) from a picked filename, else the kind default. */
function safeBaseName(fileName: string | null | undefined, kind: AttachmentKind): string {
  const fallback = kind === 'video' ? 'video' : 'photo';
  if (!fileName) return fallback;
  const base = fileName.slice(fileName.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const cleaned = stem.replace(/[^a-zA-Z0-9-_]/g, '').slice(0, 40);
  return cleaned || fallback;
}

/**
 * Derive a mime type, extension, and filename that are guaranteed consistent
 * for a picked photo or video, so the native SMS/Mail composers never get a
 * mime/extension mismatch (e.g. an original `.HEIC` filename on JPEG bytes).
 *
 * The picker's `mimeType` wins when it's a recognized type (it reflects the
 * actual output bytes); otherwise we fall back to the uri extension, then the
 * filename extension, and finally the default for the picked `kind`
 * (`image/jpeg` / `video/mp4`). The stored extension is always derived *from*
 * the resolved mime, so the two can never disagree — which matters more for
 * video: iOS's `MFMessageComposeViewController` maps the mime we hand it to a
 * UTI and rejects the send outright if it can't.
 */
export function resolveAttachmentNaming(input: PickedMedia): {
  mimeType: string;
  extension: string;
  filename: string;
  kind: AttachmentKind;
} {
  const mimeType =
    canonicalMime(input.mimeType) ??
    MIME_BY_EXT[extensionOf(input.uri) ?? ''] ??
    MIME_BY_EXT[extensionOf(input.fileName) ?? ''] ??
    DEFAULT_MIME[input.kind ?? 'image'];
  const extension = EXT_BY_MIME[mimeType];
  const kind = kindOfMime(mimeType);
  const filename = `${safeBaseName(input.fileName, kind)}.${extension}`;
  return { mimeType, extension, filename, kind };
}

/**
 * Copy a freshly picked photo or video into the app's persistent document
 * directory and return a send-ready attachment.
 *
 * Why copy: `ImagePicker` (with `quality` set) writes its output into the
 * reclaimable cache directory. "Message all" then presents one SMS/Mail sheet
 * per member, and expo-sms reads the file bytes itself at send time
 * (`Data(contentsOf:)`) — so if iOS evicts the cache copy partway through the
 * run, the attachment silently vanishes. A copy in the document directory is
 * stable for the whole run and yields a well-formed, readable `file://` uri.
 */
export async function prepareMediaAttachment(input: PickedMedia): Promise<PreparedAttachment> {
  const { mimeType, extension, filename, kind } = resolveAttachmentNaming(input);

  const dir = new Directory(Paths.document, ATTACHMENT_DIR);
  dir.create({ intermediates: true, idempotent: true });

  const stored = new File(dir, `attachment-${Date.now()}.${extension}`);
  if (stored.exists) stored.delete();

  const source = new File(input.uri);
  await source.copy(stored);

  // Reading `size` can throw on platforms without a real fs (web); the size is
  // only used for the "this is big for a text" warning, so degrade to unknown
  // rather than failing an otherwise-good attachment.
  let size: number | undefined;
  try {
    size = stored.size;
  } catch {
    size = undefined;
  }

  return { uri: stored.uri, mimeType, filename, kind, size };
}

/** @deprecated Use {@link prepareMediaAttachment}; kept for the single-person composer. */
export const prepareImageAttachment = prepareMediaAttachment;

/** The exact per-file shape `expo-sms` hands to `MFMessageComposeViewController`. */
export type SmsAttachment = { uri: string; mimeType: string; filename: string };

/** The `attachments` option shape both `expo-sms` and the composer expect. */
export type SmsAttachmentsOption = { attachments: SmsAttachment[] };

/**
 * Build the `expo-sms` `attachments` option for an optional prepared photo or
 * video, or `undefined` when there's nothing attached. Normalizes to the exact
 * `{ uri, mimeType, filename }` shape the native composer needs (dropping any
 * display-only or size fields), so the send call site stays declarative and
 * can't leak an inconsistent attachment payload.
 */
export function toSmsAttachments(
  media: SmsAttachment | null | undefined,
): SmsAttachmentsOption | undefined {
  if (!media) return undefined;
  const { uri, mimeType, filename } = media;
  return { attachments: [{ uri, mimeType, filename }] };
}

/**
 * Bytes above which an attachment is likely to give a texted recipient trouble.
 *
 * There is no single correct number: an iMessage thread happily carries ~100 MB,
 * while an MMS fallback to a non-iMessage phone is capped by the carrier —
 * commonly 1–3.5 MB, above which iOS transcodes the video down hard or the send
 * fails. 5 MB is the point where the MMS path is definitely doing something
 * lossy, so it's where we start telling the user instead of letting it surprise
 * them mid-run. Photos essentially never trip it; videos usually do.
 */
export const TEXT_ATTACHMENT_SIZE_WARNING_BYTES = 5 * 1024 * 1024;

/** Whether a file is big enough that the MMS fallback is likely to mangle it. */
export function isOversizedForText(bytes: number | null | undefined): boolean {
  return typeof bytes === 'number' && bytes > TEXT_ATTACHMENT_SIZE_WARNING_BYTES;
}

/** Human file size, e.g. `830 KB` / `24.6 MB`. Empty string when unknown. */
export function formatAttachmentSize(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * PURE: what will actually happen to the attachment on the chosen send mode —
 * shown under the attachment so a dropped file is never a silent surprise.
 *
 * The two honest caveats this surfaces:
 *  - expo-sms attachments are iOS-only (see `SMS_ATTACHMENTS_SUPPORTED`), so on
 *    Android/web the texted members get the message text and nothing else.
 *  - Mail attachments only ride the Apple/system composer; a third-party client
 *    opened by compose deep link cannot carry a file (see `email-client.ts`).
 */
export function describeAttachmentDelivery(
  mode: SendMode,
  kind: AttachmentKind | null | undefined,
  smsAttachmentsSupported: boolean,
): string | null {
  if (!kind) return null;
  const noun = kind === 'video' ? 'video' : 'photo';
  const emailNote = `each email carries the ${noun} in Apple Mail (other mail apps open without it)`;
  switch (mode) {
    case 'text':
      return smsAttachmentsSupported
        ? `Each text carries the ${noun}.`
        : `Texts can't carry attachments on this device — the ${noun} won't be sent.`;
    case 'email':
      return `${emailNote.charAt(0).toUpperCase()}${emailNote.slice(1)}.`;
    case 'both':
      return smsAttachmentsSupported
        ? `Each text carries the ${noun}, and ${emailNote}.`
        : `Texts can't carry attachments on this device — only the emailed people get the ${noun}.`;
  }
}

/**
 * PURE: the size caveat to show (and confirm) before a run, or `null` when
 * there's nothing worth warning about. Only fires when a text leg will actually
 * try to carry the file: an email-only run has no MMS ceiling, and a device
 * that can't attach to texts at all is already covered by
 * {@link describeAttachmentDelivery}.
 */
export function describeAttachmentSizeWarning(
  bytes: number | null | undefined,
  mode: SendMode,
  smsAttachmentsSupported: boolean,
): string | null {
  if (mode === 'email' || !smsAttachmentsSupported || !isOversizedForText(bytes)) return null;
  return `${formatAttachmentSize(bytes)} is large for a text. iMessage handles it, but anyone on MMS may get a heavily compressed version — or no attachment at all.`;
}
