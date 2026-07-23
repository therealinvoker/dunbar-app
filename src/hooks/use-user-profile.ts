import type { ExistingContact } from 'expo-contacts/legacy';
import { useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';
import type { Person } from '@/data/types';
import { formatBirthdayInput } from '@/lib/birthday-input';
import { persistContactPhoto } from '@/lib/avatar-storage';
import { contactToProfileFields } from '@/lib/incoming-contact';

import { setUserDisplayName } from './use-user-display-name';
import {
  clearUserContactId,
  linkMyContact,
  refreshLinkedContactCard,
  type LinkContactResult,
} from './use-linked-contact';

/**
 * The user's own contact details, editable in the Settings ▸ Profile modal and
 * persisted alongside the display name (`user_display_name`) and linked-contact
 * id (`user_contact_id`). Name + linked id keep their existing dedicated stores;
 * these five extra fields live here so the modal reacts to a link/edit
 * immediately (via `useUserProfile`) without threading a context through the
 * tree — the same module-store pattern as the display-name / linked-contact
 * stores it sits beside.
 */
export type UserProfile = {
  phone: string;
  email: string;
  mailingAddress: string;
  /** canonical `M/D` or `M/D/Y` editable string; formatted for display on read */
  birthday: string;
  /** local (persisted) uri of the user's profile photo */
  image: string;
};

/** Settings keys backing each profile field. Kept flat + consistent with `user_*`. */
const KEYS: Record<keyof UserProfile, string> = {
  phone: 'user_phone',
  email: 'user_email',
  mailingAddress: 'user_mailing_address',
  birthday: 'user_birthday',
  image: 'user_profile_image',
};

const EMPTY: UserProfile = { phone: '', email: '', mailingAddress: '', birthday: '', image: '' };

let profile: UserProfile = { ...EMPTY };
let snapshot: UserProfile = profile;
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = { ...profile };
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): UserProfile {
  return snapshot;
}

/** Load every saved profile field synchronously, before the first render. */
export function loadUserProfileSync(): void {
  profile = {
    phone: getSettingSync(KEYS.phone) ?? '',
    email: getSettingSync(KEYS.email) ?? '',
    mailingAddress: getSettingSync(KEYS.mailingAddress) ?? '',
    birthday: getSettingSync(KEYS.birthday) ?? '',
    image: getSettingSync(KEYS.image) ?? '',
  };
  snapshot = { ...profile };
}

/** The current profile (non-reactive), for async paths that can't use the hook. */
export function getUserProfile(): UserProfile {
  return profile;
}

/** Update one profile field, notify subscribers immediately, and persist it. */
export function setUserProfileField(field: keyof UserProfile, value: string): void {
  const trimmed = value.trim();
  if (profile[field] === trimmed) return;
  profile = { ...profile, [field]: trimmed };
  emit();
  void setSetting(KEYS[field], trimmed);
}

export const setUserPhone = (value: string): void => setUserProfileField('phone', value);
export const setUserEmail = (value: string): void => setUserProfileField('email', value);
export const setUserMailingAddress = (value: string): void =>
  setUserProfileField('mailingAddress', value);
export const setUserBirthday = (value: string): void => setUserProfileField('birthday', value);
export const setUserImage = (value: string): void => setUserProfileField('image', value);

/**
 * Populate the profile fields from a picked contact card: phone/email/mailing
 * address/birthday are set when the card carries them, and the photo is
 * localized to a stable on-disk copy (reusing the contact-import photo
 * persistence) before being stored. Only overwrites fields the contact actually
 * provides, so a sparse card never blanks details the user already had. Never
 * throws — a failed photo persist just leaves the existing image in place.
 */
export async function applyContactToProfile(contact: ExistingContact): Promise<void> {
  const fields = contactToProfileFields(contact);
  if (fields.phone !== undefined) setUserPhone(fields.phone);
  if (fields.email !== undefined) setUserEmail(fields.email);
  if (fields.mailingAddress !== undefined) setUserMailingAddress(fields.mailingAddress);
  if (fields.birthday !== undefined) setUserBirthday(fields.birthday);
  if (fields.photoUri) {
    const persisted = await persistContactPhoto(fields.photoUri, 'user');
    if (persisted) setUserImage(persisted);
  }
}

/**
 * Link the user's own contact card and populate the WHOLE profile from it: the
 * shared `linkMyContact` stores the contact id + display name and hands back the
 * chosen contact, which we then use to fill in phone/email/address/birthday and
 * the profile photo. Returns the same discriminated result so the caller can
 * surface a permission prompt / no-op on cancel. Never throws.
 */
export async function linkMyContactCard(): Promise<LinkContactResult> {
  const result = await linkMyContact();
  if (result.status === 'linked') {
    await applyContactToProfile(result.contact);
  }
  return result;
}

/**
 * Web/desktop self-link: populate the WHOLE profile from an already-imported
 * local {@link Person} — the user picking THEMSELVES out of their own people —
 * where the native OS contact picker is unavailable (expo-contacts is
 * native-only). Mirrors {@link linkMyContactCard}: sets the display name and
 * fills phone/email/mailing address/birthday/photo, but sources every value
 * from the local DB record instead of an OS contact. Only fills fields the
 * person actually carries, so a sparse record never blanks details the user
 * already had. The person's `photoUri` is already an app-local uri, so it's set
 * directly (no re-persist / filesystem write, which web lacks). Intentionally
 * does NOT store a linked-contact id: there's no native card to keep syncing
 * from on web, so this is a one-shot auto-fill (matching the native "link"
 * outcome's field population without the ongoing name sync). Never throws.
 */
export function linkProfileFromPerson(person: Person): void {
  const name = person.name.trim();
  if (name) setUserDisplayName(name);
  if (person.phone) setUserPhone(person.phone);
  if (person.email) setUserEmail(person.email);
  if (person.mailingAddress) setUserMailingAddress(person.mailingAddress);
  const birthday = formatBirthdayInput(person.birthday);
  if (birthday) setUserBirthday(birthday);
  if (person.photoUri) setUserImage(person.photoUri);
}

/**
 * Refresh the linked contact card: re-read the linked contact by id with the
 * full field set (including the photo) and re-apply every field it carries to
 * the profile — phone/email/address/birthday and the localized photo — while the
 * shared `refreshLinkedContactCard` keeps the display name + not-found flag in
 * sync. No-ops when nothing is linked. Never throws.
 */
export async function refreshMyContactCard(): Promise<void> {
  const contact = await refreshLinkedContactCard();
  if (contact) await applyContactToProfile(contact);
}

/**
 * Unlink the contact card: stops the display-name auto-sync (clears
 * `user_contact_id`) but intentionally keeps every field the user has, exactly
 * like the display-name unlink — the details stay; they just stop syncing.
 */
export function unlinkMyContactCard(): void {
  clearUserContactId();
}

/**
 * Reactive user profile plus per-field setters, for the Settings ▸ Profile
 * modal. Each empty string means "not set yet".
 */
export function useUserProfile(): {
  profile: UserProfile;
  setPhone: (value: string) => void;
  setEmail: (value: string) => void;
  setMailingAddress: (value: string) => void;
  setBirthday: (value: string) => void;
  setImage: (value: string) => void;
} {
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    profile: value,
    setPhone: setUserPhone,
    setEmail: setUserEmail,
    setMailingAddress: setUserMailingAddress,
    setBirthday: setUserBirthday,
    setImage: setUserImage,
  };
}
