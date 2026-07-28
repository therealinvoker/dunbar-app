import type { ExistingContact } from 'expo-contacts/legacy';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import {
  bulkAddPeople,
  clearSuppressionForExplicitAdd,
  findPersonIdByContact,
  recomputeAllScores,
} from '@/data/repository';
import { captureEvent } from '@/lib/analytics';
import { formatBirthdayInput } from '@/lib/birthday-input';
import { parseVCards, type ParsedVCard } from '@/lib/vcard';

/** A create-contact entry in the exact shape `bulkAddPeople` consumes. */
export type SharedContactEntry = {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  photoUri?: string;
  note?: string;
};

export type SharedContactImport = {
  /** vCards found in the shared file (after dropping empty ones). */
  parsed: number;
  /** new people actually created (0 when everything was a duplicate / suppressed). */
  added: number;
  /** the person to open — the first card, resolved to its surviving row. */
  personId?: string;
  /**
   * Display name of a previously-DELETED person this explicit add brought back
   * (with their surviving touchpoints / notes / birthday), so the caller can tell
   * the user a restore happened rather than silently doing nothing visible.
   * Undefined on an ordinary add.
   */
  restoredName?: string;
};

/**
 * PURE: the confirmation shown when an explicit add RESTORED a previously-deleted
 * person instead of creating someone new. Greets by first name to match the
 * ordinary "Added <first name>" copy, and says the history came back so the user
 * learns what actually happened rather than seeing a re-add appear to do nothing.
 * Falls back to nameless phrasing when the stored name has no usable token.
 */
export function restoredContactMessage(restoredName: string): string {
  const first = restoredName.trim().split(/\s+/)[0];
  return first ? `Restored ${first} and their history` : 'Restored this contact and their history';
}

/**
 * PURE: told to the user when an add succeeded but the circle they picked for it
 * did NOT get applied. Names the ring so the message is actionable rather than a
 * vague apology, and points at the fix (open the person and move them).
 *
 * This copy exists because the failure used to be completely silent — the write
 * was skipped or thrown away behind an empty catch, and the contact just quietly
 * sat in the wrong ring. A background write that can fail needs a voice.
 */
export function circleNotAppliedMessage(name: string, circleLabel: string): string {
  const first = name.trim().split(/\s+/)[0];
  const who = first ? first : 'this contact';
  return `Added ${who}, but couldn't move them to ${circleLabel} — try from their profile`;
}

/**
 * Stable, idempotent id basis for a shared contact: email → phone digits →
 * name slug. Re-sharing the same contact yields the same id, so `bulkAddPeople`
 * (insert-or-ignore by id) never creates a duplicate from a repeat share.
 * Mirrors the `imp_<basis>` scheme the spreadsheet importer uses.
 */
function idBasis(entry: { email?: string; phone?: string; name: string }): string {
  if (entry.email) return entry.email.toLowerCase();
  if (entry.phone) return entry.phone.replace(/[^0-9+]/g, '');
  return entry.name.trim().toLowerCase().replace(/\s+/g, '_') || 'contact';
}

/**
 * Map one parsed vCard to a `bulkAddPeople` entry, taking the first phone/email
 * as the primary (the repository stores one of each and folds the rest via the
 * identity merge). Falls back to an email local-part / phone for the display
 * name when the card has no `FN`/`N`. PURE — returns null when the card carries
 * no usable name, phone, or email.
 */
export function vCardToEntry(card: ParsedVCard): SharedContactEntry | null {
  const phone = card.phones.find((p) => p.trim().length > 0)?.trim();
  const email = card.emails.find((e) => e.trim().length > 0)?.trim();
  const rawName = card.name.trim() || email?.split('@')[0] || phone || '';
  if (!rawName && !phone && !email) return null;

  const name = rawName || 'Contact';
  return {
    id: `shared_${idBasis({ email, phone, name })}`,
    name,
    phone,
    email,
    photoUri: card.photoUri,
    note: card.note,
  };
}

/**
 * PURE: map every card in a shared file to importable entries, dropping empty
 * cards and de-duplicating entries that resolve to the same id within one file.
 */
export function vCardsToEntries(cards: ParsedVCard[]): SharedContactEntry[] {
  const entries: SharedContactEntry[] = [];
  const seen = new Set<string>();
  for (const card of cards) {
    const entry = vCardToEntry(card);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  return entries;
}

/**
 * Import a contact shared into Dunbar as a `.vcf` file: read the file, parse
 * every vCard, and create the people via the SAME `bulkAddPeople` path the
 * device-contacts importer uses — so E.164 phone normalization, email cleanup,
 * photo/note handling, and re-import suppression all behave identically. Then
 * runs the standard identity merge (`recomputeAllScores`) so a contact you
 * already have folds into the existing person instead of lingering as a
 * duplicate, and resolves the first card to its surviving row for navigation.
 *
 * Never throws: an unreadable file or a file with no usable contact returns a
 * zero result so the caller can no-op quietly.
 */
export async function importSharedContactFile(uri: string): Promise<SharedContactImport> {
  let text: string;
  try {
    text = await new File(uri).text();
  } catch {
    return { parsed: 0, added: 0 };
  }

  const cards = parseVCards(text);
  const entries = vCardsToEntries(cards);
  if (entries.length === 0) return { parsed: cards.length, added: 0 };

  // Sharing a card INTO Dunbar names a specific person, so it's an explicit add
  // and beats a deletion tombstone — clear suppression (and restore a
  // soft-deleted match) for every shared card before creating, or `bulkAddPeople`
  // would re-hide them on insert. The first card's restore is the one reported,
  // matching `personId`'s "open the first card" contract.
  let restoredName: string | undefined;
  for (const entry of entries) {
    const restored = await clearSuppressionForExplicitAdd({
      name: entry.name,
      phone: entry.phone,
      email: entry.email,
    });
    restoredName = restoredName ?? restored.restoredName;
  }

  const added = await bulkAddPeople(entries);
  // Fold freshly-imported rows into any existing person sharing a phone/email —
  // the same identity merge every other importer relies on for dedupe.
  await recomputeAllScores();

  const first = entries[0];
  const personId = await findPersonIdByContact({
    id: first.id,
    phone: first.phone,
    email: first.email,
  });

  if (added > 0) {
    void captureEvent('shared_contact_imported', {
      count: added,
      cards: entries.length,
      platform: Platform.OS,
    });
  }

  return { parsed: entries.length, added, personId, restoredName };
}

/**
 * PURE: map a contact returned by the native iOS contact picker
 * (`Contacts.presentContactPickerAsync`) into a `bulkAddPeople` entry — the same
 * shape the vCard and bulk-address-book importers produce, so E.164 phone
 * normalization, email cleanup, photo/note handling, dedupe, and re-import
 * suppression all behave identically no matter which source a contact came in
 * through.
 *
 * Takes the FIRST non-empty phone/email as the primary (the repository stores
 * one of each and folds the rest via the identity merge), consistent with the
 * manual-add form and the other importers. Falls back through
 * company → nickname → email local-part → phone for the display name when the
 * card has no assembled name. The id reuses the `contact_<osId>` scheme the bulk
 * address-book importer uses, so picking someone you already bulk-imported
 * collides on that exact id (insert-or-ignore) instead of creating a duplicate.
 * Returns null when the contact carries no usable name, phone, or email.
 */
/**
 * PURE: assemble a human display name from a picked/read contact using the
 * standard fallback chain — the picker's pre-joined `name`, then a manually
 * joined first/middle/last, then company → nickname → email local-part → first
 * phone. Returns `''` when the contact carries nothing usable. Shared by
 * `pickedContactToEntry` (contact import) and the linked-contact-card sync so
 * both derive the exact same name from the same contact.
 */
export function assembleContactName(contact: ExistingContact): string {
  const phone = contact.phoneNumbers?.map((p) => p.number?.trim()).find((n) => !!n) || undefined;
  const email = contact.emails?.map((e) => e.email?.trim()).find((e) => !!e) || undefined;
  const assembled = [contact.firstName, contact.middleName, contact.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return (
    contact.name?.trim() ||
    assembled ||
    contact.company?.trim() ||
    contact.nickname?.trim() ||
    email?.split('@')[0] ||
    phone ||
    ''
  );
}

/**
 * PURE decision for the linked-contact-card sync: given the contact freshly read
 * by id (or `null`/`undefined` when the id no longer resolves — deleted contact
 * or revoked permission) and the currently stored display name, decide the name
 * to keep and whether the source contact is gone.
 * - Missing contact → keep the current name, flag `notFound` (so the UI can show
 *   a subtle "contact no longer found" affordance) — never blanks the name.
 * - Contact with no usable name → keep the current name, not missing.
 * - Otherwise → the freshly assembled name, flagging `changed` when it differs
 *   from what's stored (so the caller only writes on a real change).
 */
export function resolveLinkedName(
  contact: ExistingContact | null | undefined,
  currentName: string,
): { name: string; changed: boolean; notFound: boolean } {
  if (!contact) return { name: currentName, changed: false, notFound: true };
  const name = assembleContactName(contact);
  if (!name) return { name: currentName, changed: false, notFound: false };
  return { name, changed: name !== currentName, notFound: false };
}

/**
 * The user's OWN profile fields as read off a picked contact card, for the
 * Settings ▸ Profile "Link my contact card" flow. Every field is optional — a
 * contact may carry only some of them — and the caller only overwrites the ones
 * that are present. `photoUri` is the RAW contact image uri (pre-persist); the
 * caller localizes it via `persistContactPhoto` before storing.
 */
export type ContactProfileFields = {
  phone?: string;
  email?: string;
  mailingAddress?: string;
  /** canonical `M/D` or `M/D/Y` string for the editable birthday field */
  birthday?: string;
  photoUri?: string;
};

/**
 * PURE: join a contact `Address` into a single multi-line mailing string
 * ("street\ncity, region postal\ncountry"), dropping empty parts. Returns
 * `undefined` when the address has nothing usable.
 */
export function formatContactAddress(
  address:
    | {
        street?: string;
        city?: string;
        region?: string;
        postalCode?: string;
        country?: string;
      }
    | null
    | undefined,
): string | undefined {
  if (!address) return undefined;
  const cityRegion = [address.city?.trim(), address.region?.trim()].filter(Boolean).join(', ');
  const cityRegionZip = [cityRegion, address.postalCode?.trim()].filter(Boolean).join(' ').trim();
  const lines = [address.street?.trim(), cityRegionZip, address.country?.trim()]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * PURE: convert expo-contacts' raw birthday (`month` ZERO-indexed, matching
 * JavaScript `Date`) into the canonical editable `M/D` or `M/D/Y` string. Returns
 * `undefined` when the birthday is missing/unusable so the caller leaves the
 * stored value untouched.
 */
export function contactBirthdayToInput(
  raw: { month?: number; day?: number; year?: number } | null | undefined,
): string | undefined {
  if (!raw) return undefined;
  const day = raw.day;
  const month = typeof raw.month === 'number' ? raw.month + 1 : undefined;
  if (typeof month !== 'number' || typeof day !== 'number') return undefined;
  if (!Number.isInteger(month) || !Number.isInteger(day)) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const year = typeof raw.year === 'number' && raw.year > 0 ? raw.year : null;
  return formatBirthdayInput({ month, day, year });
}

/**
 * PURE: map a picked contact into the user's own profile fields (phone, email,
 * mailing address, birthday, raw photo uri). Takes the FIRST non-empty
 * phone/email/address, consistent with the contact importers. Every field is
 * omitted when the contact carries nothing usable for it, so the caller only
 * overwrites what the card actually provides.
 */
export function contactToProfileFields(contact: ExistingContact): ContactProfileFields {
  const phone = contact.phoneNumbers?.map((p) => p.number?.trim()).find((n) => !!n) || undefined;
  const email = contact.emails?.map((e) => e.email?.trim()).find((e) => !!e) || undefined;
  const mailingAddress = formatContactAddress(
    contact.addresses?.find((a) => !!formatContactAddress(a)),
  );
  const birthday = contactBirthdayToInput(contact.birthday);
  // Prefer the full-resolution rawImage (requested alongside Image on the by-id
  // re-fetch), falling back to the thumbnail; `persistContactPhoto` localizes
  // whichever we get. `imageAvailable` gates both — it's the flag iOS sets when
  // the contact actually has a photo.
  const photoUri = contact.imageAvailable
    ? contact.rawImage?.uri?.trim() || contact.image?.uri?.trim() || undefined
    : undefined;
  return { phone, email, mailingAddress, birthday, photoUri };
}

export function pickedContactToEntry(contact: ExistingContact): SharedContactEntry | null {
  const phone = contact.phoneNumbers?.map((p) => p.number?.trim()).find((n) => !!n) || undefined;
  const email = contact.emails?.map((e) => e.email?.trim()).find((e) => !!e) || undefined;

  const rawName = assembleContactName(contact);
  if (!rawName && !phone && !email) return null;

  const photoUri = contact.imageAvailable ? contact.image?.uri?.trim() || undefined : undefined;
  return {
    id: `contact_${contact.id}`,
    name: rawName || 'Contact',
    phone,
    email,
    photoUri,
    note: contact.note?.trim() || undefined,
  };
}

/**
 * Import ONE contact chosen from the native iOS contact picker (already mapped
 * to a `SharedContactEntry`, so the user may have reviewed/edited it in the form
 * first) through the EXACT same path as the vCard share importer: create via
 * `bulkAddPeople` (E.164 / email normalization, photo/note, re-import
 * suppression), run the identity merge (`recomputeAllScores`) so a contact you
 * already have folds into the existing person instead of duplicating, and
 * resolve the entry to its surviving row for navigation. Never throws.
 *
 * Picking a specific person out of the address book is an EXPLICIT add, so it
 * beats a deletion tombstone: any suppression on this identity is cleared and a
 * soft-deleted match is restored FIRST, otherwise `bulkAddPeople` would insert
 * the row and immediately re-hide it — the person would appear to vanish.
 */
export async function importPickedContact(entry: SharedContactEntry): Promise<SharedContactImport> {
  const restored = await clearSuppressionForExplicitAdd({
    name: entry.name,
    phone: entry.phone,
    email: entry.email,
  });
  const added = await bulkAddPeople([entry]);
  // Fold the freshly-created row into any existing person sharing a phone/email
  // — the same identity merge every other importer relies on for dedupe.
  await recomputeAllScores();

  // Resolve who this contact actually BECAME, for the caller to navigate to and
  // to apply a chosen circle to.
  //
  // The lookup leads because it alone knows about the identity merge above: when
  // `recomputeAllScores` folds the restored row into the freshly-imported one it
  // DELETES the row `restoredPersonId` names, so trusting the restore blindly
  // would hand back an id that no longer exists and the circle write would go
  // nowhere — the same silent no-op, differently caused.
  //
  // The restored id is the fallback for the case that has no visible row at all:
  // the lookup filters to `hidden = 0`, so a person the add matched but did not
  // surface resolves to undefined. That is what dropped the user's chosen circle
  // — the caller had no id to apply it to, and the failure went unreported.
  const personId =
    (await findPersonIdByContact({
      id: entry.id,
      phone: entry.phone,
      email: entry.email,
    })) ?? restored.restoredPersonId;

  if (added > 0) {
    void captureEvent('contact_picked_imported', { platform: Platform.OS });
  }

  return { parsed: 1, added, personId, restoredName: restored.restoredName };
}
