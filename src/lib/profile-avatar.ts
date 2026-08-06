import { resolveStoredPhotoUri } from './avatar-path';

/**
 * Pick the uri for the user's OWN profile avatar (the Profile editor's top
 * avatar and the pinned "You" card on the native Inner circle).
 *
 * Prefers the user's own profile photo (`user_profile_image`, set by "Change
 * photo" / contact link) whenever it's loadable on THIS platform. When it isn't —
 * the reported bug: a contact linked on native persists a `contact-avatars/…`
 * on-disk ref that `resolveStoredPhotoUri` drops on desktop web — it falls back
 * to the designated self person's `photoUri`, the EXACT same field the "You"
 * circle renders (the sync-surviving inline `data:` thumbnail, which resolves on
 * web). Returns `undefined` only when neither source is loadable, so the shared
 * `Avatar` draws the initials monogram. Independent of the linked-contact state:
 * the photo shows from the persisted store whether or not the live OS contact is
 * currently findable.
 *
 * Extracted here (from the Profile screen) so both the Profile editor and the
 * Circles screen can reuse ONE resolution without pulling the whole Profile
 * screen's native import chain into Circles.
 */
export function resolveProfileAvatarUri(
  profileImage?: string,
  selfPhotoUri?: string,
): string | undefined {
  if (resolveStoredPhotoUri(profileImage)) return profileImage;
  if (resolveStoredPhotoUri(selfPhotoUri)) return selfPhotoUri;
  return undefined;
}
