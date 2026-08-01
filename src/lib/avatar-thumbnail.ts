import { requireOptionalNativeModule } from 'expo';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { resolveStoredPhotoUri, shareableAvatarThumb } from '@/lib/avatar-path';

/**
 * Inline contact-photo thumbnails.
 *
 * A contact's full-size photo lives on disk in the app's document directory and
 * therefore only exists on the device that imported it — the QR/LAN device sync
 * copies the SQLite database, not the image files. A small JPEG stored INSIDE
 * the database rides that existing channel for free, so the desktop shows real
 * photos instead of initials.
 *
 * The spec matches what `dunbar-helper` already embeds in its CSV export (96px,
 * JPEG, `data:` URI), so helper-imported and phone-imported photos are visually
 * consistent and cost the same. Measured across 40 real full-size contact
 * likenesses (avg 262 KB each), 96px JPEG lands at ~2–7 KB encoded, i.e. ~3–10 KB
 * once base64-inflated into a `data:` URI.
 */

/** Longest stored edge, in pixels. Matches `dunbar-helper`'s `sips -Z 96`. */
export const THUMBNAIL_MAX_EDGE_PX = 96;

/** JPEG quality (0–1). 0.5 measured at ~4 KB average for a 96px contact photo. */
export const THUMBNAIL_JPEG_COMPRESS = 0.5;

/**
 * Refuse to store anything larger than this. A 96px JPEG physically can't reach
 * it (measured max ~10 KB as a `data:` URI), so this only ever fires on a
 * pathological source — an extremely tall image, or an encoder that ignored the
 * resize. It bounds worst-case database growth rather than trusting the encoder.
 */
export const THUMBNAIL_MAX_BYTES = 16 * 1024;

/**
 * Minimal shape of the `expo-image-manipulator` surface used below, so the
 * module is referenced through one narrow, checked contract and can be
 * substituted in tests without a native binding.
 */
type ManipulatorModule = {
  ImageManipulator: {
    manipulate(uri: string): {
      resize(size: { width?: number | null; height?: number | null }): {
        renderAsync(): Promise<{
          saveAsync(options: {
            format: unknown;
            compress?: number;
            base64?: boolean;
          }): Promise<{ uri: string; base64?: string }>;
        }>;
      };
    };
  };
  SaveFormat: { JPEG: unknown };
};

/** `undefined` = not probed yet; `null` = probed, unavailable in this binary. */
let cachedModule: ManipulatorModule | null | undefined;

/**
 * Load `expo-image-manipulator` ONLY when its native side is actually present.
 *
 * This is the OTA-safety gate. `expo-image-manipulator` ships native code, so a
 * JS-only update delivered to an older binary would not have it. Importing the
 * package at module scope there would throw while the module graph evaluates
 * and take the app down on launch; probing the native registry first and
 * requiring lazily means the package's factory never runs unless the binary can
 * back it. Result: this file is safe to ship over the air, and thumbnail
 * generation simply stays dormant until a native build includes the module.
 */
function loadManipulator(): ManipulatorModule | null {
  if (cachedModule !== undefined) return cachedModule;
  cachedModule = null;
  // Web/desktop has no photo files on disk to thumbnail in the first place.
  if (Platform.OS === 'web') return cachedModule;
  try {
    if (requireOptionalNativeModule('ExpoImageManipulator') === null) return cachedModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedModule = require('expo-image-manipulator') as ManipulatorModule;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

/** Forget the probe result. Test seam — the real probe is stable within a launch. */
export function resetThumbnailEncoderCache(): void {
  cachedModule = undefined;
}

/**
 * True when this build can actually encode thumbnails. Callers use it to skip
 * the work entirely rather than failing per photo, so a binary without the
 * native module does no wasted database or file reads.
 */
export function isThumbnailEncoderAvailable(): boolean {
  return loadManipulator() !== null;
}

/**
 * Encode `sourceUri` (an absolute, on-device image uri) into a small inline
 * `data:image/jpeg;base64,…` thumbnail, or `undefined` when it can't be made.
 *
 * Never throws: a missing file, an unreadable/corrupt image, or an absent
 * encoder all yield `undefined` so a single bad photo can never fail an import
 * or stall the backfill. Oversized results are discarded rather than stored
 * (see {@link THUMBNAIL_MAX_BYTES}).
 *
 * Only the width is pinned. Giving both dimensions would stretch a non-square
 * photo, and avatars are rendered as cover-cropped circles where the SHORTER
 * edge is what has to stay sharp — so pinning width keeps aspect ratio, keeps
 * one axis at exactly 96px, and needs a single decode pass.
 */
export async function encodeAvatarThumbnail(sourceUri: string): Promise<string | undefined> {
  const trimmed = sourceUri?.trim();
  if (!trimmed) return undefined;
  const manipulator = loadManipulator();
  if (!manipulator) return undefined;

  try {
    const rendered = await manipulator.ImageManipulator.manipulate(trimmed)
      .resize({ width: THUMBNAIL_MAX_EDGE_PX })
      .renderAsync();
    const saved = await rendered.saveAsync({
      format: manipulator.SaveFormat.JPEG,
      compress: THUMBNAIL_JPEG_COMPRESS,
      base64: true,
    });
    // `saveAsync` also writes the result into the cache directory. Across a
    // whole-address-book backfill that's thousands of files we never read, so
    // drop each one as we go instead of leaving it for iOS to reclaim.
    deleteQuietly(saved.uri);
    if (!saved.base64) return undefined;
    const uri = `data:image/jpeg;base64,${saved.base64}`;
    return uri.length > THUMBNAIL_MAX_BYTES ? undefined : uri;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the best inline `data:` avatar to SHARE for a contact, or `null` when
 * none can be produced.
 *
 * Shared-circle contributions ride the same DB-sync channel as
 * {@link encodeAvatarThumbnail}'s output: a peer device never has this contact's
 * photo FILE, only whatever inline bytes we hand them. So a `contact-avatars/…`
 * file reference — how most locally-imported avatars are stored — is useless to a
 * peer and must be turned into inline base64 before it can travel.
 *
 * Order of preference:
 *   1. An already-inline `data:` image (the synced `photoThumb`, surfaced as the
 *      display uri) — share it verbatim; it's already the bounded thumbnail.
 *   2. Otherwise encode a bounded thumbnail from the full-size on-device file
 *      (native only; web/desktop has no photo files, so this yields `null` and
 *      the peer falls back to initials).
 *
 * Never throws — a missing/unreadable file or an encoder-less build yields
 * `null` so a single bad photo can't fail a contribution.
 *
 * @param displayUri  the contact's display photo uri (`Person.photoUri`) — the
 *                     inline thumbnail when one exists, else the file ref.
 * @param fullUri     the contact's full-size photo uri (`Person.photoFullUri`) —
 *                     the raw file ref, used as the encode source.
 */
export async function resolveShareableAvatarThumb(
  displayUri: string | null | undefined,
  fullUri?: string | null,
): Promise<string | null> {
  const inline = shareableAvatarThumb(displayUri) ?? shareableAvatarThumb(fullUri);
  if (inline) return inline;

  const source = (fullUri ?? displayUri)?.trim();
  if (!source) return null;
  const absolute = resolveStoredPhotoUri(source);
  if (!absolute) return null;
  return (await encodeAvatarThumbnail(absolute)) ?? null;
}

function deleteQuietly(uri: string | undefined): void {
  if (!uri) return;
  try {
    new File(uri).delete();
  } catch {
    // The temp file is the OS cache's problem if we can't remove it.
  }
}
