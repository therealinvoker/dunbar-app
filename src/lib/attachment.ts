import { Directory, File, Paths } from 'expo-file-system';

/** The subset of an `ImagePicker` asset the broadcast composer needs. */
export type PickedImage = {
  uri: string;
  mimeType?: string;
  fileName?: string | null;
};

/** A send-ready attachment: a stable `file://` uri with a matching mime + filename. */
export type PreparedAttachment = {
  uri: string;
  mimeType: string;
  filename: string;
};

/** Persistent subfolder (never auto-purged like the cache dir) for picked images. */
const ATTACHMENT_DIR = 'broadcast-attachments';

const DEFAULT_MIME = 'image/jpeg';

/** File extension → canonical image mime type. */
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
};

/** Canonical image mime type → the extension we store the file under. */
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
};

/** Fold common non-canonical mime spellings onto the canonical one we support. */
const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
};

/** The extension of a path or filename, lower-cased, without the dot; `null` if none. */
function extensionOf(path: string | null | undefined): string | null {
  if (!path) return null;
  const clean = path.split(/[?#]/)[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

/** A recognized, canonical image mime type from a raw mime string, else `null`. */
function canonicalMime(mime: string | null | undefined): string | null {
  if (!mime) return null;
  const lower = mime.toLowerCase().trim();
  const normalized = MIME_ALIASES[lower] ?? lower;
  return EXT_BY_MIME[normalized] ? normalized : null;
}

/** A filesystem-safe base name (no extension) from a picked filename, else `photo`. */
function safeBaseName(fileName: string | null | undefined): string {
  if (!fileName) return 'photo';
  const base = fileName.slice(fileName.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const cleaned = stem.replace(/[^a-zA-Z0-9-_]/g, '').slice(0, 40);
  return cleaned || 'photo';
}

/**
 * Derive a mime type, extension, and filename that are guaranteed consistent
 * for a picked image, so the native SMS/Mail composers never get a
 * mime/extension mismatch (e.g. an original `.HEIC` filename on JPEG bytes).
 *
 * The picker's `mimeType` wins when it's a recognized image type (it reflects
 * the actual output bytes); otherwise we fall back to the uri extension, then
 * the filename extension, and finally `image/jpeg`. The stored extension is
 * always derived *from* the resolved mime, so the two can never disagree.
 */
export function resolveAttachmentNaming(input: PickedImage): {
  mimeType: string;
  extension: string;
  filename: string;
} {
  const mimeType =
    canonicalMime(input.mimeType) ??
    MIME_BY_EXT[extensionOf(input.uri) ?? ''] ??
    MIME_BY_EXT[extensionOf(input.fileName) ?? ''] ??
    DEFAULT_MIME;
  const extension = EXT_BY_MIME[mimeType];
  const filename = `${safeBaseName(input.fileName)}.${extension}`;
  return { mimeType, extension, filename };
}

/**
 * Copy a freshly picked image into the app's persistent document directory and
 * return a send-ready attachment.
 *
 * Why copy: `ImagePicker` (with `quality` set) writes its output into the
 * reclaimable cache directory. "Message all" then presents one SMS/Mail sheet
 * per member, and expo-sms reads the file bytes itself at send time
 * (`Data(contentsOf:)`) — so if iOS evicts the cache copy partway through the
 * run, the attachment silently vanishes. A copy in the document directory is
 * stable for the whole run and yields a well-formed, readable `file://` uri.
 */
export async function prepareImageAttachment(input: PickedImage): Promise<PreparedAttachment> {
  const { mimeType, extension, filename } = resolveAttachmentNaming(input);

  const dir = new Directory(Paths.document, ATTACHMENT_DIR);
  dir.create({ intermediates: true, idempotent: true });

  const stored = new File(dir, `attachment-${Date.now()}.${extension}`);
  if (stored.exists) stored.delete();

  const source = new File(input.uri);
  await source.copy(stored);

  return { uri: stored.uri, mimeType, filename };
}

/** The `attachments` option shape both `expo-sms` and the composer expect. */
export type SmsAttachmentsOption = { attachments: PreparedAttachment[] };

/**
 * Build the `expo-sms` `attachments` option for an optional prepared image, or
 * `undefined` when there's no photo. Normalizes to the exact
 * `{ uri, mimeType, filename }` shape the native composer needs (dropping any
 * display-only fields), so the send call site stays declarative and can't leak
 * an inconsistent attachment payload.
 */
export function toSmsAttachments(
  image: PreparedAttachment | null | undefined,
): SmsAttachmentsOption | undefined {
  if (!image) return undefined;
  const { uri, mimeType, filename } = image;
  return { attachments: [{ uri, mimeType, filename }] };
}
