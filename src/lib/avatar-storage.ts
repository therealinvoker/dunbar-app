import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import {
  CONTACT_AVATARS_DIR,
  isPersistedContactPhotoUri,
  toStoredPhotoUri,
} from '@/lib/avatar-path';

export { CONTACT_AVATARS_DIR, isPersistedContactPhotoUri };

const DATA_IMAGE_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const KNOWN_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif']);

/** Alphanumeric + dash/underscore only; falls back to `unknown` if empty. */
export function sanitizePersonId(personId: string): string {
  const cleaned = personId.replace(/[^a-zA-Z0-9-_]/g, '');
  return cleaned || 'unknown';
}

/**
 * True when a stored photo URI still points at the reclaimable iOS cache
 * (expo-contacts thumbnail path). Used to gate a one-shot re-import backfill.
 */
export function isEphemeralContactPhotoUri(uri: string | null | undefined): boolean {
  if (!uri) return false;
  return (
    uri.includes('/Caches/') ||
    uri.includes('CNContactThumbnailImageDataKey') ||
    (uri.includes('/Contacts/') && !isPersistedContactPhotoUri(uri))
  );
}

/**
 * True when a stored photo URI is a remote `http(s)://` URL — i.e. not yet
 * localized to a `file://` copy. Gates the remote-avatar localize backfill and
 * lets the Avatar render initials for it instead of a stalling network load.
 */
export function isRemoteContactPhotoUri(uri: string | null | undefined): boolean {
  if (!uri) return false;
  return /^https?:\/\//i.test(uri.trim());
}

/** Mime + extension + base64 payload from a `data:image/...;base64,...` URI. */
export function parseDataImageUri(
  uri: string,
): { mime: string; ext: string; base64: string } | undefined {
  const match = DATA_IMAGE_RE.exec(uri.trim());
  if (!match) return undefined;
  const mime = match[1].toLowerCase();
  const ext = EXT_BY_MIME[mime];
  if (!ext) return undefined;
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64) return undefined;
  return { mime, ext, base64 };
}

/** File extension from a path/uri, defaulting to `png` (expo-contacts thumbnails). */
export function extensionFromPhotoUri(uri: string): string {
  const clean = uri.split(/[?#]/)[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return 'png';
  const ext = base.slice(dot + 1).toLowerCase();
  if (!KNOWN_EXTS.has(ext)) return 'png';
  return ext === 'jpeg' ? 'jpg' : ext;
}

/**
 * WEB ONLY: turn a `blob:`/`file:`/http(s) image URI into a self-contained
 * base64 `data:image/...` URI so it can be STORED durably (a `blob:` object URL
 * is session-scoped and dead after reload). Uses `fetch` → `Blob` →
 * `FileReader.readAsDataURL`, all available in the Electron webview. Returns
 * `undefined` — never throws — when the runtime lacks fetch/FileReader, the blob
 * isn't an image, or the network/read fails, so callers fall back to initials.
 */
async function webUriToDataImageUri(uri: string): Promise<string | undefined> {
  try {
    if (typeof fetch !== 'function' || typeof FileReader === 'undefined') return undefined;
    const res = await fetch(uri);
    const blob = await res.blob();
    // Guard against a non-image blob (e.g. a stale/expired object URL that
    // resolved to something else) slipping into the photo column.
    if (blob.type && !blob.type.startsWith('image/')) return undefined;
    const dataUri = await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
    // Only accept a real `data:image/...` result (a typeless blob would yield a
    // non-image data URI, which an <img> can't render).
    return dataUri && /^data:image\//i.test(dataUri) ? dataUri : undefined;
  } catch {
    return undefined;
  }
}

function ensureAvatarsDir(): Directory {
  const dir = new Directory(Paths.document, CONTACT_AVATARS_DIR);
  dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/** Bound a remote avatar download so an offline/slow host never stalls import. */
const REMOTE_PHOTO_TIMEOUT_MS = 8_000;

/**
 * Download a remote avatar into `dest`, bounded by {@link REMOTE_PHOTO_TIMEOUT_MS}
 * via an `AbortController`. Returns the local `file://` uri on success, or
 * `undefined` on timeout/network failure so the row falls back to initials
 * (and a later backfill pass retries) — never throws, never hangs.
 */
async function downloadRemoteContactPhoto(url: string, dest: File): Promise<string | undefined> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REMOTE_PHOTO_TIMEOUT_MS);
  try {
    const file = await File.downloadFileAsync(url, dest, {
      idempotent: true,
      signal: controller.signal,
    });
    return file.uri;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Copy or decode a contact photo into the persistent document `contact-avatars/`
 * folder and return the stable RELATIVE reference to store in the database
 * (`contact-avatars/<file>` — see {@link toStoredPhotoUri}; resolve it for
 * rendering with `resolveStoredPhotoUri`). Never throws — returns `undefined`
 * on empty input or I/O failure so imports are never blocked.
 *
 * - Already under `contact-avatars/` → returned as the relative reference.
 * - `http(s)://` → downloaded into the document dir (bounded timeout); returns
 *   the relative reference, or `undefined` if the download fails/times out.
 * - `data:image/...;base64,...` → decoded and written.
 * - Bare path / `file://` → copied into the document dir.
 */
export async function persistContactPhoto(
  sourceUri: string,
  personId: string,
): Promise<string | undefined> {
  const trimmed = sourceUri?.trim();
  if (!trimmed) return undefined;

  // The Mac desktop app runs dunbar-app as Expo Web, where expo-file-system is a no-op stub
  // (Directory.create() / File.write() are warn-only and never actually write), so the native
  // localize path below silently DROPS every imported contact photo — the reason data:-URI photos
  // from the helper CSV never appear on the desktop. A `data:` image URI is already self-contained
  // and renders straight from an <Image>, so on web keep it AS-IS. Native still localizes to a
  // document-dir file (better for thousands of contacts and remote/ephemeral uris).
  if (Platform.OS === 'web') {
    // Already self-contained → keep verbatim.
    if (parseDataImageUri(trimmed)) return trimmed;
    // Anything else the web image picker hands us (a `blob:` object URL, a
    // `file:`/http(s) URL) is NOT durable: `blob:` is session-scoped and dies on
    // reload, and file:/remote URLs aren't guaranteed reachable after a restart
    // in the desktop webview. Convert to a self-contained base64 `data:` URI so
    // the stored photo survives a restart. Returns undefined if conversion fails
    // (no fetch/FileReader, non-image blob, network error) — never throws.
    return await webUriToDataImageUri(trimmed);
  }

  try {
    if (isPersistedContactPhotoUri(trimmed)) return toStoredPhotoUri(trimmed);

    const safeId = sanitizePersonId(personId);
    const dir = ensureAvatarsDir();

    if (isRemoteContactPhotoUri(trimmed)) {
      const ext = extensionFromPhotoUri(trimmed);
      const dest = new File(dir, `${safeId}.${ext}`);
      return toStoredPhotoUri(await downloadRemoteContactPhoto(trimmed, dest));
    }

    const data = parseDataImageUri(trimmed);
    if (data) {
      const dest = new File(dir, `${safeId}.${data.ext}`);
      // Re-imports hand us the same photo again; a decoded-size match means the
      // persisted copy is already current, so skip the rewrite. (Same-size
      // different-bytes is possible but vanishingly rare for photos.)
      const padding = data.base64.endsWith('==') ? 2 : data.base64.endsWith('=') ? 1 : 0;
      const decodedSize = Math.floor(data.base64.length / 4) * 3 - padding;
      if (dest.exists && dest.size === decodedSize) return toStoredPhotoUri(dest.uri);
      if (dest.exists) dest.delete();
      dest.create();
      dest.write(data.base64, { encoding: 'base64' });
      return toStoredPhotoUri(dest.uri);
    }

    const ext = extensionFromPhotoUri(trimmed);
    const dest = new File(dir, `${safeId}.${ext}`);
    const source = new File(trimmed);
    // Every sync hands us a FRESH cache path even when the photo is unchanged.
    // A byte-size match with the already-persisted copy means the delete+copy
    // below would be pure waste (2,000 photos × every daily sync), so skip it.
    const unchanged = dest.exists && dest.size !== null && dest.size === source.size;
    if (unchanged) return toStoredPhotoUri(dest.uri);
    if (dest.exists) dest.delete();
    await source.copy(dest);
    return toStoredPhotoUri(dest.uri);
  } catch {
    return undefined;
  }
}
