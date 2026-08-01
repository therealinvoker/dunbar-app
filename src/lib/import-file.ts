import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import * as XLSX from 'xlsx';

import { importSpreadsheetPeople, type SpreadsheetPerson } from '@/data/repository';
import { parseBirthdayInput } from '@/lib/birthday-input';

export type FileImportResult = {
  /** user dismissed the picker */
  canceled?: boolean;
  /** new people created */
  count: number;
  /** existing people whose signals (messages / last contact) changed */
  updated?: number;
  /** rows that had no usable name/email/phone */
  skipped?: number;
  /** human-readable failure reason */
  error?: string;
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

/** Spreadsheet mime types we let the picker surface (csv, xls, xlsx). */
const SHEET_TYPES = [
  'text/csv',
  'text/comma-separated-values',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Find the first header key whose normalized form satisfies `match`. */
function findKey(keys: string[], match: (n: string) => boolean): string | undefined {
  return keys.find((k) => match(norm(k)));
}

/**
 * Parse a birthday cell into the shared `{ month, day, year }` shape, reusing the
 * same `parseBirthdayInput` used by the in-app birthday editor so the format is
 * identical everywhere. Accepts the `M/D` / `M/D/Y` forms that parser handles,
 * plus a common ISO-ish `YYYY-MM-DD` / `YYYY/MM/DD` export order (reordered to
 * `M/D/Y` before parsing). Returns `undefined` when the cell is empty/unparseable.
 */
function parseBirthdayCell(raw: string): SpreadsheetPerson['birthday'] {
  const value = raw.trim();
  if (!value) return undefined;
  const iso = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  const parsed = iso
    ? parseBirthdayInput(`${iso[2]}/${iso[3]}/${iso[1]}`)
    : parseBirthdayInput(value);
  return parsed ?? undefined;
}

function mapRows(rows: Record<string, unknown>[]): {
  people: SpreadsheetPerson[];
  skipped: number;
} {
  if (rows.length === 0) return { people: [], skipped: 0 };
  const keys = Object.keys(rows[0]);

  const nameKey = findKey(keys, (n) =>
    ['name', 'fullname', 'contactname', 'displayname', 'contact'].includes(n),
  );
  const firstKey = findKey(keys, (n) => ['firstname', 'first', 'givenname'].includes(n));
  const lastKey = findKey(keys, (n) => ['lastname', 'last', 'surname', 'familyname'].includes(n));
  const emailKey = findKey(keys, (n) => n.includes('email') || n === 'mail');
  const phoneKey = findKey(
    keys,
    (n) =>
      n.includes('phone') ||
      n.includes('mobile') ||
      n.includes('cell') ||
      n === 'tel' ||
      n.includes('telephone'),
  );
  // Optional companion-export columns: source, message_count, last_contacted_at.
  const messageCountKey = findKey(keys, (n) => n.includes('message') && n.includes('count'));
  const lastContactKey = findKey(keys, (n) => n.includes('last') && n.includes('contact'));
  const sourceKey = findKey(keys, (n) => n === 'source');
  // Optional profile columns from our template: birthday, mailing address, notes.
  // Accept common header variants (Birthday / DOB / Date of Birth; Address /
  // Mailing Address / Postal Address; Notes / Note). Guard the address match so
  // an "Email Address" column never gets treated as the postal address.
  const birthdayKey = findKey(
    keys,
    (n) => n.includes('birthday') || n.includes('birthdate') || n === 'dob' || n === 'dateofbirth',
  );
  const addressKey = findKey(
    keys,
    (n) => !n.includes('email') && (n.includes('address') || n.includes('postal') || n === 'mailing'),
  );
  const notesKey = findKey(keys, (n) => n === 'note' || n === 'notes' || n.includes('note'));
  // Optional contact-photo column (the macOS helper appends `photo` with a `data:` thumbnail).
  const photoKey = findKey(
    keys,
    (n) => n === 'photo' || n === 'photouri' || n === 'avatar' || n === 'image' || n === 'picture',
  );
  // Optional STABLE source-identity column (the macOS helper appends `contact_id` = the Contacts
  // ZUNIQUEID). Lets a re-import recognise the SAME person even after the user corrected a
  // phone/email inside Dunbar, instead of inserting a duplicate. Absent for every other source.
  const contactIdKey = findKey(
    keys,
    (n) => n === 'contactid' || n === 'sourceid' || n === 'sourceref' || n === 'externalid',
  );

  const cell = (row: Record<string, unknown>, key?: string) =>
    key && row[key] != null ? String(row[key]).trim() : '';

  let skipped = 0;
  const people: SpreadsheetPerson[] = [];
  for (const row of rows) {
    const name =
      cell(row, nameKey) || [cell(row, firstKey), cell(row, lastKey)].filter(Boolean).join(' ');
    const email = cell(row, emailKey);
    const phone = cell(row, phoneKey);
    if (!name && !email && !phone) {
      skipped += 1;
      continue;
    }

    const messageRaw = cell(row, messageCountKey);
    const messageCount = messageRaw ? Number(messageRaw.replace(/[^0-9.]/g, '')) : NaN;
    const lastRaw = cell(row, lastContactKey);
    const lastContactAt = lastRaw ? Date.parse(lastRaw) : NaN;
    const source = cell(row, sourceKey);
    const birthday = parseBirthdayCell(cell(row, birthdayKey));
    const mailingAddress = cell(row, addressKey);
    const notes = cell(row, notesKey);
    // Only forward an embedded `data:` image (the helper's AddressBook thumbnail). Anything else
    // (a bare path, a URL, a stray value) is dropped here; `importSpreadsheetPeople` re-validates.
    const photo = cell(row, photoKey);
    const photoUri = photo.startsWith('data:image/') ? photo : undefined;
    const contactId = cell(row, contactIdKey);

    people.push({
      name,
      email: email || undefined,
      phone: phone || undefined,
      messageCount: Number.isFinite(messageCount) ? messageCount : undefined,
      lastContactAt: Number.isFinite(lastContactAt) ? lastContactAt : undefined,
      source: source || undefined,
      birthday,
      mailingAddress: mailingAddress || undefined,
      notes: notes || undefined,
      photoUri,
      contactId: contactId || undefined,
    });
  }
  return { people, skipped };
}

/**
 * Parse raw CSV text into the row shape `importSpreadsheetPeople` expects.
 *
 * Reuses the exact same column-detection / mapping logic as the file picker
 * path: the CSV is read into a worksheet with `XLSX.read(..., { type: 'string' })`
 * and run through the shared `mapRows`, so `source` / `message_count` /
 * `last_contacted_at` columns are detected identically. Used by the Mac→phone
 * Messages handoff, where the CSV body arrives over the network instead of from
 * a file. Returns `[]` for empty / unreadable text.
 */
export function parseCsvText(text: string): SpreadsheetPerson[] {
  if (!text.trim()) return [];
  // `raw: true` keeps every cell as its literal typed text. Without it SheetJS
  // auto-coerces date-like cells (birthdays, last-contacted dates) into Excel
  // serial numbers, which loses the user's format — and a bare `M/D` birthday.
  const workbook = XLSX.read(text, { type: 'string', raw: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  return mapRows(rows).people;
}

/**
 * Let the user pick a CSV/XLS/Google-Sheets export, parse it, map the
 * name/email/phone columns, and import the contacts. Everything is parsed
 * on-device; the file is never uploaded anywhere.
 */
export async function importFromFile(): Promise<FileImportResult> {
  if (!isNative) return { count: 0, error: 'Not available on this device' };
  try {
    const picked = await DocumentPicker.getDocumentAsync({
      type: SHEET_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (picked.canceled || !picked.assets?.length) return { canceled: true, count: 0 };

    const asset = picked.assets[0];
    const base64 = await new File(asset.uri).base64();
    // `raw: true` preserves literal cell text (see `parseCsvText`) so date-like
    // columns aren't coerced to Excel serial numbers before we map them.
    const workbook = XLSX.read(base64, { type: 'base64', raw: true });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) return { count: 0, error: 'That file had no readable sheet' };

    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    const { people, skipped } = mapRows(rows);
    if (people.length === 0) {
      return { count: 0, skipped, error: 'No name, email, or phone columns found' };
    }

    const { added, updated } = await importSpreadsheetPeople(people);
    return { count: added, updated, skipped };
  } catch {
    return { count: 0, error: "Couldn't read that file" };
  }
}
