import * as Calendar from 'expo-calendar/legacy';
import * as Contacts from 'expo-contacts/legacy';
import { Platform } from 'react-native';

import { bulkAddPeople, type CalendarMeeting } from '@/data/repository';
import {
  classifyContactsPermission,
  type ContactsPermissionInput,
} from '@/lib/contacts-permission';
import { normalizePhone } from '@/lib/format';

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

type ContactRows = Awaited<ReturnType<typeof Contacts.getContactsAsync>>['data'];

/**
 * Pull *all* device contacts in as Network people. Pages through the address
 * book so large devices (thousands of contacts) import fully — a single
 * unpaged fetch is slow and can be truncated. No-ops gracefully if denied.
 *
 * @param limit optional cap on the number of contacts to import (default: all).
 * @param onProgress optional 0..1 across fetch pages (~0–0.15) then
 *   photo-persist + insert (~0.15–1). Callers map this into overall UI %.
 */
export async function importContacts(
  limit?: number,
  onProgress?: (fraction: number) => void,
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
      Contacts.Fields.Image,
    ];

    // Fetch occupies ~0–0.15 of import progress; persist/insert the rest.
    // Without a known total page count we nudge upward per page (capped).
    const FETCH_END = 0.15;
    onProgress?.(0);
    const all: ContactRows = [];
    const pageSize = 500;
    let pageOffset = 0;
    let pageIndex = 0;
    for (;;) {
      const { data, hasNextPage } = await Contacts.getContactsAsync({
        fields,
        pageSize,
        pageOffset,
      });
      all.push(...data);
      pageIndex += 1;
      // Soft estimate: assume ~20 pages max for progress; never exceed FETCH_END.
      onProgress?.(Math.min(FETCH_END, (pageIndex / 20) * FETCH_END));
      if (data.length === 0 || !hasNextPage) break;
      if (limit != null && all.length >= limit) break;
      pageOffset += data.length;
    }
    onProgress?.(FETCH_END);

    const named = all.filter((c) => !!c.name && !!c.id);
    const capped = limit != null ? named.slice(0, limit) : named;
    const entries = capped.map((c) => ({
      id: `contact_${c.id}`,
      name: c.name as string,
      phone: normalizePhone(c.phoneNumbers?.[0]?.number ?? '') || undefined,
      email: c.emails?.[0]?.email || undefined,
      photoUri: c.imageAvailable ? c.image?.uri || undefined : undefined,
    }));

    const count = await bulkAddPeople(entries, (f) =>
      onProgress?.(FETCH_END + f * (1 - FETCH_END)),
    );
    onProgress?.(1);
    return { granted: true, count };
  } catch {
    // Permission succeeded; fetch/persist failed — do not mislabel as permission.
    return { granted: true, count: 0, importFailed: true };
  }
}
