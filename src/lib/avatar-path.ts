import { Paths } from 'expo-file-system';
import { Platform } from 'react-native';

/** Persistent subfolder under the document directory for contact photos. */
export const CONTACT_AVATARS_DIR = 'contact-avatars';

/** How the folder appears INSIDE an absolute uri (legacy stored form). */
const ABSOLUTE_MARKER = `/${CONTACT_AVATARS_DIR}/`;
/** How the folder appears at the head of the relative reference we persist. */
const STORED_PREFIX = `${CONTACT_AVATARS_DIR}/`;

/**
 * Sources a browser can load from a STORED reference: self-contained (`data:`)
 * or a real remote URL (`https?:`). A `blob:` object URL is deliberately NOT
 * here — it's session-scoped, so any blob we read back from the database is
 * stale/dead. Freshly-picked blobs are converted to `data:` by
 * `persistContactPhoto` BEFORE being stored, so the in-session preview still
 * works; only the never-loadable stored-blob case is dropped here.
 */
const WEB_LOADABLE_RE = /^(data|https?):/i;

/**
 * The file name of a contact avatar, from either the relative reference we
 * persist (`contact-avatars/x.png`) or a legacy ABSOLUTE uri pointing into the
 * avatars folder. `undefined` for anything that isn't one of our avatar files.
 */
export function contactAvatarFileName(uri: string | null | undefined): string | undefined {
  const trimmed = uri?.trim();
  if (!trimmed) return undefined;
  const marker = trimmed.lastIndexOf(ABSOLUTE_MARKER);
  const start =
    marker >= 0
      ? marker + ABSOLUTE_MARKER.length
      : trimmed.startsWith(STORED_PREFIX)
        ? STORED_PREFIX.length
        : -1;
  if (start < 0) return undefined;
  return trimmed.slice(start) || undefined;
}

/** True when `uri` names a file in our persistent avatars folder (either form). */
export function isPersistedContactPhotoUri(uri: string | null | undefined): boolean {
  return contactAvatarFileName(uri) !== undefined;
}

/**
 * The form a photo reference takes in the database. Our own avatar files are
 * reduced to a device-independent `contact-avatars/<file>` reference; anything
 * else (a `data:` image, a remote URL, an OS cache path) is returned unchanged.
 *
 * Absolute paths must never be persisted: the iOS container UUID in them is
 * reassigned on reinstall, so a stored absolute path rots on the phone itself,
 * and it is meaningless on a second device after a QR sync copies the database.
 */
export function toStoredPhotoUri(uri: string | null | undefined): string | undefined {
  const trimmed = uri?.trim();
  if (!trimmed) return undefined;
  const file = contactAvatarFileName(trimmed);
  return file ? `${STORED_PREFIX}${file}` : trimmed;
}

/** Current document-directory uri without its trailing slash; `''` if unavailable. */
/**
 * Pick which of a row's two photo columns an avatar should render.
 *
 * The inline thumbnail wins whenever there is one, because it is the only
 * source that survives a device sync — the sync copies the database, not the
 * image files, so a `contact-avatars/…` reference resolves to nothing on the
 * receiving device. Falling back to the stored reference keeps the importing
 * device (and rows whose photo is already an inline `data:` uri) working
 * unchanged, and returning `undefined` lets the caller draw initials.
 *
 * An empty `thumb` means "generation was attempted and can't succeed", which
 * reads the same as absent here.
 */
export function displayPhotoUri(
  thumb: string | null | undefined,
  full: string | null | undefined,
): string | undefined {
  return thumb?.trim() || full?.trim() || undefined;
}

/**
 * The avatar SOURCE a card should hand to its `<img>`/`<Image>` so that "sorts
 * as has-photo" and "actually renders a photo" can never diverge on a surface.
 *
 * Returns the first of the row's two photo columns that `resolveStoredPhotoUri`
 * can LOAD on this platform (an inline `data:`/remote image, or — on native — an
 * on-disk avatar file), preferring the sync-surviving thumbnail exactly like
 * {@link displayPhotoUri}. When NEITHER is loadable here (e.g. a phone-only
 * `contact-avatars/…` file reference viewed on desktop web), it falls back to
 * the raw `thumb || full` so nothing regresses on the surface that CAN load it,
 * and the shared "Has photo" test (`resolveStoredPhotoUri(photoUri)`) correctly
 * reports no displayable photo here. `undefined` only when the row has neither.
 *
 * Mirrors {@link resolveProfileAvatarUri}, which picks the loadable source for
 * the user's OWN avatar — this is the same idea for a contact row's two columns.
 */
export function displayableAvatarUri(
  thumb: string | null | undefined,
  full: string | null | undefined,
): string | undefined {
  if (resolveStoredPhotoUri(thumb)) return thumb?.trim();
  if (resolveStoredPhotoUri(full)) return full?.trim();
  return displayPhotoUri(thumb, full);
}

/**
 * The avatar to carry in a SHARED-circle contribution: ONLY an inline `data:`
 * image is safe to share, because it is fully self-contained and survives the
 * hop to another member's device. A `contact-avatars/…` file reference (or any
 * `blob:` / `file:` path) resolves to nothing on a peer — the op carries the
 * database bytes, never the image files — so it is dropped here rather than
 * shared as a dead reference. Returns the inline image, or `null` (draw
 * initials). Pass the person's DISPLAY photo (`Person.photoUri`, already the
 * inline thumbnail when the row has one — see `displayPhotoUri`).
 */
export function shareableAvatarThumb(photoUri: string | null | undefined): string | null {
  const trimmed = photoUri?.trim();
  return trimmed && /^data:/i.test(trimmed) ? trimmed : null;
}

function documentDirUri(): string {
  try {
    const doc = Paths.document as unknown as { uri?: string } | string | undefined;
    const uri = typeof doc === 'string' ? doc : doc?.uri;
    return uri ? uri.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

/**
 * Turn a stored photo reference into a uri loadable on THIS device, or
 * `undefined` when there is nothing to load (callers then render initials).
 *
 * Avatar files are resolved against the CURRENT document directory, so a row
 * survives the iOS container UUID changing under it. On web/desktop nothing on
 * disk is reachable — the device sync copies the SQLite database but not the
 * image files, and Electron logs `Not allowed to load local resource` for every
 * `file://` it is handed — so on-disk references are dropped here rather than
 * being sent to an <Image>/<img> that is guaranteed to fail.
 */
export function resolveStoredPhotoUri(stored: string | null | undefined): string | undefined {
  const trimmed = stored?.trim();
  if (!trimmed) return undefined;
  if (Platform.OS === 'web') return WEB_LOADABLE_RE.test(trimmed) ? trimmed : undefined;
  const file = contactAvatarFileName(trimmed);
  if (!file) return trimmed;
  const dir = documentDirUri();
  return dir ? `${dir}/${CONTACT_AVATARS_DIR}/${file}` : undefined;
}
