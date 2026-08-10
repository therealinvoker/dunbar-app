import * as Calendar from 'expo-calendar/legacy';
import * as Contacts from 'expo-contacts/legacy';
import { Platform } from 'react-native';

import type { CircleKey } from '@/constants/theme';
import { bulkAddPeople, type CalendarMeeting } from '@/data/repository';
import type { Birthday } from '@/lib/birthdays';
import {
  classifyContactsPermission,
  type ContactsPermissionInput,
} from '@/lib/contacts-permission';
import { normalizePhone } from '@/lib/format';
import { backfillContactThumbnails } from '@/lib/thumbnail-backfill';

export type { ContactsPermissionClass, ContactsPermissionInput } from '@/lib/contacts-permission';
export { classifyContactsPermission } from '@/lib/contacts-permission';

export type ImportResult = {
  granted: boolean;
  /** number of new records created (people or touchpoints) */
  count: number;
  /** true when the platform can't provide this source (e.g. web) */
  unavailable?: boolean;
  /**
   * Permission permanently denied (`canAskAgain: false`) — the system will not
   * show a dialog; the user must enable Contacts in iOS/Android Settings.
   */
  needsSettings?: boolean;
  /**
   * Permission was granted but fetch/persist threw — not a permission failure.
   */
  importFailed?: boolean;
};

export type CalendarAccess = {
  granted: boolean;
  /** true when the platform can't provide a calendar (e.g. web) */
  unavailable?: boolean;
  /** Contacts only: permanently denied; open system Settings */
  needsSettings?: boolean;
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * Only count attendees from reasonably small meetings — a 30-person all-hands
 * is a weak relationship signal, a 1:1 or small recurring sync is a strong one.
 */
const MAX_ATTENDEES = 8;

/** Prompt for calendar access. Must be called from the foreground (UI thread). */
export async function requestCalendarAccess(): Promise<CalendarAccess> {
  if (!isNative) return { granted: false, unavailable: true };
  try {
    const { status } = await Calendar.requestCalendarPermissionsAsync();
    return { granted: status === 'granted' };
  } catch {
    return { granted: false };
  }
}

/** Read current contacts permission without prompting (safe for silent resync). */
export async function getContactsAccess(): Promise<CalendarAccess> {
  if (!isNative) return { granted: false, unavailable: true };
  try {
    const permission = await Contacts.getPermissionsAsync();
    const classified = classifyContactsPermission(permission);
    if (classified.granted) return { granted: true };
    return { granted: false, needsSettings: classified.needsSettings };
  } catch {
    return { granted: false };
  }
}

/** Read current calendar permission without prompting (safe from a background task). */
export async function getCalendarAccess(): Promise<CalendarAccess> {
  if (!isNative) return { granted: false, unavailable: true };
  try {
    const { status } = await Calendar.getCalendarPermissionsAsync();
    return { granted: status === 'granted' };
  } catch {
    return { granted: false };
  }
}

async function eventCalendarIds(): Promise<string[]> {
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  return calendars.map((c) => c.id);
}

/**
 * Scan a single time window and return the small-meeting attendees found in it.
 * Bounded work suitable for one background-task slice — the caller advances the
 * window across runs. Frequency + name/email only; event details stay on-device.
 */
export async function scanCalendarWindow(
  start: number,
  end: number,
): Promise<CalendarMeeting[]> {
  if (!isNative || end <= start) return [];
  const ids = await eventCalendarIds();
  if (ids.length === 0) return [];

  let events: Awaited<ReturnType<typeof Calendar.getEventsAsync>> = [];
  try {
    events = await Calendar.getEventsAsync(ids, new Date(start), new Date(end));
  } catch {
    return [];
  }

  const meetings: CalendarMeeting[] = [];
  for (const event of events) {
    const occurredAt = new Date(event.startDate as string).getTime();
    if (Number.isNaN(occurredAt)) continue;

    let attendees: Awaited<ReturnType<typeof Calendar.getAttendeesForEventAsync>> = [];
    try {
      attendees = await Calendar.getAttendeesForEventAsync(event.id);
    } catch {
      continue;
    }
    // Skip solo events and large broadcasts — small meetings signal closeness.
    if (attendees.length < 2 || attendees.length > MAX_ATTENDEES) continue;

    for (const a of attendees) {
      if (a.isCurrentUser) continue;
      const email = (a.email ?? '').trim().toLowerCase();
      if (!email || !email.includes('@')) continue;
      const name = a.name?.trim() || email.split('@')[0];
      meetings.push({ email, name, occurredAt });
    }
  }
  return meetings;
}

type FetchedContact = Awaited<ReturnType<typeof Contacts.getContactsAsync>>['data'][number];

/** A device contact mapped to the minimal shape `bulkAddPeople` consumes. */
export type DeviceContactEntry = {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  photoUri?: string;
  /** month/day (+ optional year) parsed from the device card, when present */
  birthday?: Birthday;
  /** first postal address formatted into a single human-readable line, when present */
  mailingAddress?: string;
  /**
   * STABLE device-contact identifier (the raw OS id). Set by {@link importContactsByIds}
   * so `bulkAddPeople` can anchor the device id to the resolved person (`contacts-id`
   * point) — the anchor that keeps the intake-routing guard idempotent when a "new"
   * device id turns out to be a person already sorted into a real circle.
   */
  contactsId?: string;
};

/** The structured postal-address components expo-contacts exposes on a card. */
export type DeviceAddressComponents = {
  street?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
};

/**
 * PURE: format ONE raw expo-contacts postal address (structured components) into
 * a single clean, human-readable line, or `undefined` when there's nothing
 * usable. Empty components are skipped; region + postal code are joined with a
 * space ("BC V6B 1A1") and the resulting parts joined with ", ". Never throws.
 * Mirrors `deviceBirthdayToEntry` as the address's small pure mapper.
 */
export function formatDeviceAddress(
  addr: DeviceAddressComponents | null | undefined,
): string | undefined {
  if (!addr) return undefined;
  const clean = (v: string | null | undefined): string =>
    typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  const street = clean(addr.street);
  const city = clean(addr.city);
  const region = clean(addr.region);
  const postalCode = clean(addr.postalCode);
  const country = clean(addr.country);
  const regionPostal = [region, postalCode].filter(Boolean).join(' ');
  const parts = [street, city, regionPostal, country].filter(Boolean);
  const out = parts.join(', ');
  return out.length > 0 ? out : undefined;
}

/**
 * PURE: convert expo-contacts' raw `Contacts.Date` birthday into the stored
 * human-indexed shape (month 1-12, day 1-31, optional year), or `undefined`
 * when it's missing/unusable. expo-contacts reports `month` ZERO-indexed
 * (January = 0, matching JavaScript `Date`), so we add 1 to normalise it. Years
 * are frequently absent on contact cards, so a missing/zero year is fine.
 */
export function deviceBirthdayToEntry(
  raw: { month?: number; day?: number; year?: number } | null | undefined,
): Birthday | undefined {
  if (!raw) return undefined;
  const day = raw.day;
  const month = typeof raw.month === 'number' ? raw.month + 1 : undefined;
  if (typeof month !== 'number' || typeof day !== 'number') return undefined;
  if (!Number.isInteger(month) || !Number.isInteger(day)) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const year = typeof raw.year === 'number' && raw.year > 0 ? raw.year : undefined;
  return year !== undefined ? { month, day, year } : { month, day };
}

/**
 * PURE: map ONE raw device contact to the minimal import entry, or `null` when
 * it has no usable id/name. Mapping happens per fetched page (see
 * `importContacts`) so we never retain the full raw address book — every
 * contact's `phoneNumbers`/`emails` arrays plus its `image` object — in memory
 * at once, which is the OOM vector that crashes very large (19k+) books.
 *
 * Keeps only the FIRST phone/email (the repository stores one of each and folds
 * the rest via the identity merge), matching the other importers. Never throws:
 * a malformed contact (e.g. a phone value that trips normalization) yields
 * `null` and is skipped rather than aborting the whole import.
 *
 * Photo: iOS reports `imageAvailable` whenever the card has ANY likeness, but the
 * cheap `image` THUMBNAIL (`CNContactThumbnailImageDataKey`) can be absent for a
 * contact whose full-resolution `rawImage` (`CNContactImageDataKey`) is present —
 * e.g. iCloud-/CardDAV-synced cards whose thumbnail was never generated on this
 * device. Reading ONLY `image` dropped those photos on import even though they
 * render fine in Messages/Contacts (which use the full image), leaving the person
 * on initials. So fall back to `rawImage` when the thumbnail is missing (the
 * thumbnail stays PREFERRED — it's smaller/faster to localize for the common
 * case). Mirrors the profile-link path (`contactToProfileFields`), which already
 * fetches Image + RawImage and prefers the full image. Both are file URIs (not
 * in-memory bytes), so the fallback adds no OOM pressure on very large books.
 */
export function deviceContactToImportEntry(c: FetchedContact): DeviceContactEntry | null {
  try {
    if (!c?.name || !c?.id) return null;
    return {
      id: `contact_${c.id}`,
      name: c.name,
      phone: normalizePhone(c.phoneNumbers?.[0]?.number ?? '') || undefined,
      email: c.emails?.[0]?.email || undefined,
      photoUri: c.imageAvailable ? c.image?.uri || c.rawImage?.uri || undefined : undefined,
      birthday: deviceBirthdayToEntry(c.birthday),
      mailingAddress: formatDeviceAddress(c.addresses?.[0]),
    };
  } catch {
    return null;
  }
}

/**
 * Pull *all* device contacts in as Network people. Pages through the address
 * book so large devices (thousands of contacts) import fully — a single
 * unpaged fetch is slow and can be truncated. No-ops gracefully if denied.
 *
 * @param limit optional cap on the number of importable (named) contacts to
 *   take (default: all).
 * @param onProgress optional 0..1 across fetch pages (~0–0.15) then
 *   photo-persist + insert (~0.15–1). Callers map this into overall UI %.
 * @param circle target circle for NEWLY-created rows only (default 'network').
 *   `bulkAddPeople` assigns the circle on INSERT — existing people keep whatever
 *   circle they're already in — so the daily re-sync can route freshly-found
 *   contacts into the intake ("New") circle without touching anyone else.
 */
export async function importContacts(
  limit?: number,
  onProgress?: (fraction: number) => void,
  circle: CircleKey = 'network',
): Promise<ImportResult> {
  if (!isNative) return { granted: false, count: 0, unavailable: true };

  let permission: ContactsPermissionInput;
  try {
    permission = await Contacts.requestPermissionsAsync();
  } catch {
    // Permission API itself failed — treat as not granted (can still ask).
    return { granted: false, count: 0, needsSettings: false };
  }

  const classified = classifyContactsPermission(permission);
  if (!classified.granted) {
    return {
      granted: false,
      count: 0,
      needsSettings: classified.needsSettings,
    };
  }

  try {
    // Intentionally omit Contacts.Fields.Note: Apple requires the
    // `com.apple.developer.contacts.notes` entitlement to fetch notes, and
    // without it getContactsAsync throws CNError unauthorizedKeys (failing
    // the entire import). We do not have that entitlement.
    const fields = [
      Contacts.Fields.Name,
      Contacts.Fields.PhoneNumbers,
      Contacts.Fields.Emails,
      // Fetch BOTH the thumbnail and the full image: `imageAvailable` can be true
      // with only `rawImage` present (thumbnail not generated for iCloud/CardDAV
      // cards), so requesting Image alone silently dropped those photos on import.
      // `deviceContactToImportEntry` prefers the thumbnail and falls back to the
      // full image. Both come back as file URIs, so this adds no memory pressure.
      Contacts.Fields.Image,
      Contacts.Fields.RawImage,
      Contacts.Fields.Birthday,
      Contacts.Fields.Addresses,
    ];

    // Fetch occupies ~0–0.15 of import progress; persist/insert the rest.
    // Without a known total page count we nudge upward per page (capped).
    const FETCH_END = 0.15;
    onProgress?.(0);
    // Map each page to the compact entry shape as it arrives and let the raw
    // page be GC'd, so we hold only ONE small array — not the entire raw
    // address book plus the derived filter/slice/map copies. Retaining every
    // raw contact (phone/email arrays + image object) is the OOM crash on
    // 19k+ books.
    const entries: DeviceContactEntry[] = [];
    const pageSize = 500;
    let pageOffset = 0;
    let pageIndex = 0;
    for (;;) {
      const { data, hasNextPage } = await Contacts.getContactsAsync({
        fields,
        pageSize,
        pageOffset,
      });
      for (const c of data) {
        if (limit != null && entries.length >= limit) break;
        const entry = deviceContactToImportEntry(c);
        if (entry) entries.push(entry);
      }
      pageIndex += 1;
      // Soft estimate: assume ~20 pages max for progress; never exceed FETCH_END.
      onProgress?.(Math.min(FETCH_END, (pageIndex / 20) * FETCH_END));
      if (data.length === 0 || !hasNextPage) break;
      if (limit != null && entries.length >= limit) break;
      pageOffset += data.length;
    }
    onProgress?.(FETCH_END);

    const count = await bulkAddPeople(
      entries,
      (f) => onProgress?.(FETCH_END + f * (1 - FETCH_END)),
      circle,
    );
    onProgress?.(1);
    // Photos just landed on disk with no inline thumbnail yet, and a thumbnail
    // is what makes them survive a device sync. Kick the backfill now rather
    // than waiting for the next launch, so someone who imports and immediately
    // syncs to their desktop still gets real avatars there. Fire-and-forget and
    // self-throttling — it never delays the import returning.
    backfillContactThumbnails();
    return { granted: true, count };
  } catch {
    // Permission succeeded; fetch/persist failed — do not mislabel as permission.
    return { granted: true, count: 0, importFailed: true };
  }
}

/**
 * Cheaply page through the address book collecting ONLY contact identifiers —
 * `fields: []` fetches no names/phones/emails/images, so this stays fast and
 * memory-light even on very large (19k+) books. Used by the foreground
 * snapshot diff to detect newly-added contacts without the expensive full
 * import. Returns [] on web / when the fetch throws.
 */
export async function fetchDeviceContactIds(): Promise<string[]> {
  if (!isNative) return [];
  try {
    const ids: string[] = [];
    const pageSize = 1000;
    let pageOffset = 0;
    for (;;) {
      const { data, hasNextPage } = await Contacts.getContactsAsync({
        fields: [],
        pageSize,
        pageOffset,
      });
      for (const c of data) {
        if (c?.id) ids.push(c.id);
      }
      if (data.length === 0 || !hasNextPage) break;
      pageOffset += data.length;
    }
    return ids;
  } catch {
    return [];
  }
}

/** A device birthday keyed to the person id an imported contact would carry. */
export type DeviceBirthdayEntry = { id: string; birthday: Birthday };

/**
 * Page through the address book collecting ONLY birthdays — `fields:
 * [Birthday]` keeps each fetch fast and memory-light even on very large (19k+)
 * books, and each raw page is mapped to a small `{ id, birthday }` entry and
 * then dropped so we never retain the whole book. Every id is namespaced
 * `contact_<osId>` to match how imported people are keyed, so the one-time
 * backfill can join straight onto existing rows. Returns [] on web / when the
 * fetch throws. Contacts without a usable birthday are skipped.
 */
export async function fetchDeviceBirthdays(): Promise<DeviceBirthdayEntry[]> {
  if (!isNative) return [];
  try {
    const out: DeviceBirthdayEntry[] = [];
    const pageSize = 1000;
    let pageOffset = 0;
    for (;;) {
      const { data, hasNextPage } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Birthday],
        pageSize,
        pageOffset,
      });
      for (const c of data) {
        if (!c?.id) continue;
        const birthday = deviceBirthdayToEntry(c.birthday);
        if (birthday) out.push({ id: `contact_${c.id}`, birthday });
      }
      if (data.length === 0 || !hasNextPage) break;
      pageOffset += data.length;
    }
    return out;
  } catch {
    return [];
  }
}

/** A device mailing address keyed to the person id an imported contact carries. */
export type DeviceAddressEntry = { id: string; mailingAddress: string };

/**
 * Page through the address book collecting ONLY postal addresses — `fields:
 * [Addresses]` keeps each fetch fast and memory-light even on very large (19k+)
 * books, and each raw page is mapped to a small `{ id, mailingAddress }` entry
 * and then dropped so we never retain the whole book. Every id is namespaced
 * `contact_<osId>` to match how imported people are keyed, so the one-time
 * backfill can join straight onto existing rows. Returns [] on web / when the
 * fetch throws. Contacts without a usable address are skipped.
 */
export async function fetchDeviceAddresses(): Promise<DeviceAddressEntry[]> {
  if (!isNative) return [];
  try {
    const out: DeviceAddressEntry[] = [];
    const pageSize = 1000;
    let pageOffset = 0;
    for (;;) {
      const { data, hasNextPage } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Addresses],
        pageSize,
        pageOffset,
      });
      for (const c of data) {
        if (!c?.id) continue;
        const mailingAddress = formatDeviceAddress(c.addresses?.[0]);
        if (mailingAddress) out.push({ id: `contact_${c.id}`, mailingAddress });
      }
      if (data.length === 0 || !hasNextPage) break;
      pageOffset += data.length;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Import just the given device contact `osIds` (raw OS identifiers, WITHOUT the
 * `contact_` prefix) through the hardened bulk path, filing the new rows into
 * `circle`. Fetches full fields for only this small subset (fast), maps each via
 * `deviceContactToImportEntry`, and defers to `bulkAddPeople` — so dedupe,
 * re-hide of suppressed identities, and photo persistence all apply. Throws on a
 * fetch/persist failure so the caller can leave the snapshot unadvanced and
 * retry next foreground; returns the number of new people created otherwise.
 */
export async function importContactsByIds(
  osIds: string[],
  circle: CircleKey,
): Promise<number> {
  if (!isNative || osIds.length === 0) return 0;
  const fields = [
    Contacts.Fields.Name,
    Contacts.Fields.PhoneNumbers,
    Contacts.Fields.Emails,
    // Image + RawImage so a card with only a full image (no generated thumbnail)
    // still imports its photo — see `deviceContactToImportEntry` and `importContacts`.
    Contacts.Fields.Image,
    Contacts.Fields.RawImage,
    Contacts.Fields.Birthday,
    Contacts.Fields.Addresses,
  ];
  const entries: DeviceContactEntry[] = [];
  // Chunk the id filter so a large batch stays well under any query limit.
  const CHUNK = 500;
  for (let i = 0; i < osIds.length; i += CHUNK) {
    const slice = osIds.slice(i, i + CHUNK);
    const { data } = await Contacts.getContactsAsync({ id: slice, fields });
    for (const c of data) {
      const entry = deviceContactToImportEntry(c);
      if (entry) {
        // Carry the raw OS id as the stable anchor so `bulkAddPeople` can bind this
        // device id to the person it resolves to (by strong identity OR — for an intake
        // import — by name), keeping the "don't re-file a sorted contact into New" guard
        // idempotent across future re-imports. Left off `deviceContactToImportEntry`
        // itself so that pure mapper's shape (and its tests) stay unchanged.
        if (c.id) entry.contactsId = c.id;
        entries.push(entry);
      }
    }
  }
  return bulkAddPeople(entries, undefined, circle);
}
