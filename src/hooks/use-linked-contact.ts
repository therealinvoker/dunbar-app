import * as Contacts from 'expo-contacts/legacy';
import { useSyncExternalStore } from 'react';
import { Keyboard, Platform } from 'react-native';

import { getSettingSync, setSetting } from '@/data/repository';
import { classifyContactsPermission } from '@/lib/contacts-permission';
import { assembleContactName, resolveLinkedName } from '@/lib/incoming-contact';

import { getUserDisplayName, setUserDisplayName } from './use-user-display-name';

const USER_CONTACT_ID_KEY = 'user_contact_id';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

// Module-level store so the Profile row reflects a link/unlink/refresh
// immediately (via `useLinkedContact`) without threading a context through the
// tree — the same pattern as the user-display-name store it sits beside.
// `contactId` is the OS contact id the user picked once (iOS has no public
// "Me"-card API); `notFound` is a transient flag raised when a later re-read of
// that id fails to resolve (contact deleted or permission revoked), so the UI
// can show a subtle affordance while keeping the last known name.
let userContactId = '';
let contactNotFound = false;
let snapshot: { contactId: string; notFound: boolean } = { contactId: '', notFound: false };
const listeners = new Set<() => void>();

function rebuildSnapshot(): void {
  snapshot = { contactId: userContactId, notFound: contactNotFound };
}

function emit(): void {
  rebuildSnapshot();
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): { contactId: string; notFound: boolean } {
  return snapshot;
}

/** Load the saved linked-contact id synchronously, before the first render. */
export function loadUserContactIdSync(): void {
  userContactId = getSettingSync(USER_CONTACT_ID_KEY) ?? '';
  contactNotFound = false;
  rebuildSnapshot();
}

/** The current linked-contact id (non-reactive), for async/refresh paths. */
export function getUserContactId(): string {
  return userContactId;
}

/** Link (or re-link) to a picked contact id: clears any stale not-found flag. */
export function setUserContactId(id: string): void {
  const trimmed = id.trim();
  if (trimmed === userContactId && !contactNotFound) return;
  userContactId = trimmed;
  contactNotFound = false;
  emit();
  void setSetting(USER_CONTACT_ID_KEY, trimmed);
}

/**
 * Unlink the contact card. Clears the stored id (and the not-found flag) but
 * intentionally leaves the current display name in place — the user keeps the
 * name they were using; it just stops auto-syncing.
 */
export function clearUserContactId(): void {
  if (!userContactId && !contactNotFound) return;
  userContactId = '';
  contactNotFound = false;
  emit();
  void setSetting(USER_CONTACT_ID_KEY, '');
}

// Only the identity fields the name-assembly chain reads. Intentionally omits
// Note (Apple requires the notes entitlement, which we don't hold — requesting
// it would throw and fail the whole read).
const REFRESH_FIELDS = [
  Contacts.Fields.Name,
  Contacts.Fields.FirstName,
  Contacts.Fields.MiddleName,
  Contacts.Fields.LastName,
  Contacts.Fields.Company,
  Contacts.Fields.Nickname,
  Contacts.Fields.PhoneNumbers,
  Contacts.Fields.Emails,
];

/**
 * Re-read the linked contact by id and update the stored display name if it
 * changed. Best-effort and never throws: a missing/deleted contact (or a failed
 * read) keeps the last known name and raises the `notFound` flag instead of
 * clearing anything. No-ops when no card is linked. Triggered on app foreground
 * and when the Profile screen (Settings tab) regains focus.
 */
export async function refreshLinkedContactName(): Promise<void> {
  const id = userContactId;
  if (!id) return;

  let contact: Contacts.ExistingContact | undefined;
  try {
    contact = await Contacts.getContactByIdAsync(id, REFRESH_FIELDS);
  } catch {
    contact = undefined;
  }

  const { name, changed, notFound } = resolveLinkedName(contact ?? null, getUserDisplayName());
  if (notFound !== contactNotFound) {
    contactNotFound = notFound;
    emit();
  }
  if (changed) setUserDisplayName(name);
}

export type LinkContactResult =
  | { status: 'linked'; name: string; contact: Contacts.ExistingContact }
  | { status: 'cancelled' }
  | { status: 'denied'; needsSettings: boolean }
  | { status: 'unavailable' };

/**
 * Link the user's own contact card: request contacts permission (so the later
 * by-id re-read can keep the name in sync), then present the native picker. On
 * a chosen contact, store its id and set the display name from the same
 * name-assembly fallbacks the importer uses. The chosen `contact` is returned in
 * the `linked` result so a caller (e.g. the Profile modal) can also populate the
 * user's other fields (phone/email/address/birthday/photo) from the same pick.
 * Returns a discriminated result so the caller can surface a permission prompt /
 * no-op on cancel. Never throws.
 */
export async function linkMyContact(): Promise<LinkContactResult> {
  if (!isNative) return { status: 'unavailable' };

  let permission;
  try {
    permission = await Contacts.requestPermissionsAsync();
  } catch {
    return { status: 'denied', needsSettings: false };
  }
  const classified = classifyContactsPermission(permission);
  if (!classified.granted) {
    return { status: 'denied', needsSettings: classified.needsSettings };
  }

  // Resign first responder before presenting the native picker — a focused
  // TextInput otherwise wedges CNContactPickerViewController so the promise
  // never resolves (see use-contact-picker for the full rationale).
  Keyboard.dismiss();

  let contact;
  try {
    contact = await Contacts.presentContactPickerAsync();
  } catch {
    return { status: 'cancelled' };
  }
  if (!contact) return { status: 'cancelled' };

  const name = assembleContactName(contact);
  setUserContactId(contact.id);
  if (name) setUserDisplayName(name);
  return { status: 'linked', name, contact };
}

/**
 * Reactive linked-contact state for the Profile row: the linked contact id
 * (empty string ⇒ not linked) and whether the last re-read failed to resolve.
 */
export function useLinkedContact(): { contactId: string; notFound: boolean } {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
