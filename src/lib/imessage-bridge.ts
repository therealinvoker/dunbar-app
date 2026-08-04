/**
 * Bridge between the Dunbar app and the iMessage app extension via a shared App
 * Group container (`group.com.dunbarapp.mobile`).
 *
 * The extension is a separate process with no access to the app's SQLite DB, so
 * the two sides talk through JSON files in the shared container:
 *
 *  - App → Extension `dunbar-imessage-contacts.json`: a lean, privacy-minimal
 *    `[{ personId, displayName, initials? }]` snapshot (NO notes/history/
 *    relationship data — it is re-derivable from the local DB and clearable).
 *  - App → Extension `dunbar-imessage-circles.json`: `[{ key, label, color }]`
 *    derived from the circle registry (`@/lib/circles`).
 *  - App → Extension `dunbar-imessage-custom-starters.json`: `string[]` of the
 *    user's own conversation starters (from the settings table). Privacy-minimal
 *    (just the starter strings) and clearable; the extension appends them as a
 *    "Custom" category after the bundled curated ones.
 *  - Extension → App `dunbar-imessage-pending-circle-ops.json`: append-only
 *    `[{ personId?, newName?, circleKey?, newCircleLabel?, at }]` — the sender's
 *    choices, applied (match-or-create) on the app's next foreground. A
 *    `newCircleLabel` op targets a brand-new circle (resolved reuse-by-label
 *    else created) rather than an existing `circleKey`.
 *
 * The PURE logic (`serializeImessageContacts`, `serializeImessageCircles`,
 * `drainCircleOps`) is separated from the native file I/O so it stays unit
 * testable without the native binding. `expo-file-system@56` exposes
 * `Paths.appleSharedContainers`, which resolves the App Group container URL, so
 * no custom native module is needed. All the runtime functions are best-effort
 * (swallow errors) and native-only (they no-op on web).
 */

import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { EarthtoneCircleColors } from '@/constants/theme';
import { addCircle, getCirclesSync, listCircles } from '@/data/circles';
import { createManualPerson, getSetting, listPeople, setCircle } from '@/data/repository';
import type { Person } from '@/data/types';
import { CIRCLE_COLOR_PRESETS, type CircleDef, ringCircles } from '@/lib/circles';
import {
  CONVERSATION_STARTERS_CUSTOM_KEY,
  normalizeCustomStarters,
  parseCustomStarters,
} from '@/lib/custom-starters';

/** The shared App Group identifier both the app and the extension belong to. */
export const APP_GROUP_ID = 'group.com.dunbarapp.mobile';

/** App → Extension: the lean contact snapshot the picker searches. */
export const IMESSAGE_CONTACTS_FILE = 'dunbar-imessage-contacts.json';
/** App → Extension: the circle registry snapshot the picker offers. */
export const IMESSAGE_CIRCLES_FILE = 'dunbar-imessage-circles.json';
/** App → Extension: the user's own conversation starters (a plain `string[]`). */
export const IMESSAGE_CUSTOM_STARTERS_FILE = 'dunbar-imessage-custom-starters.json';
/** Extension → App: the append-only queue of pending "add to circle" choices. */
export const IMESSAGE_PENDING_OPS_FILE = 'dunbar-imessage-pending-circle-ops.json';

/** One entry in the App → Extension contact snapshot (privacy-minimal). */
export type ImessageContact = {
  personId: string;
  displayName: string;
  initials?: string;
};

/** One entry in the App → Extension circle snapshot. */
export type ImessageCircle = {
  key: string;
  label: string;
  color: string;
};

/**
 * One "add to circle" op the extension appended. `personId` present = an
 * existing Dunbar person; `newName` present = a name the sender typed (applied
 * match-or-create). `at` is the ms timestamp the choice was made.
 *
 * `newCircleLabel` present = the sender chose "New circle" and typed a label
 * instead of picking an existing one. In that case `circleKey` may be empty; the
 * app resolves the label to a circle key on apply (reuse an existing circle with
 * a case-insensitive label match, else create one with sensible defaults).
 */
export type CircleOp = {
  personId?: string;
  newName?: string;
  circleKey?: string;
  newCircleLabel?: string;
  at: number;
};

/**
 * PURE: project the local people into the lean, privacy-minimal snapshot the
 * extension needs — `personId`, `displayName`, and optional `initials` only. No
 * notes, history, phone/email, or relationship data ever crosses into the shared
 * container. Skips rows with no id or a blank name and de-duplicates by id.
 */
export function serializeImessageContacts(people: readonly Person[]): ImessageContact[] {
  const out: ImessageContact[] = [];
  const seen = new Set<string>();
  for (const person of people) {
    const personId = person?.id;
    if (!personId || seen.has(personId)) continue;
    const displayName = (person.name ?? '').trim();
    if (!displayName) continue;
    seen.add(personId);
    const initials = (person.initials ?? '').trim();
    out.push(initials ? { personId, displayName, initials } : { personId, displayName });
  }
  return out;
}

/**
 * PURE: project the circle registry into the `[{ key, label, color }]` the
 * extension renders. Built-in circles carry no stored color (they are
 * theme-driven), so fall back to the Earthtone ring palette — and a neutral grey
 * for any key not in it — so the extension always has a concrete swatch.
 */
export function serializeImessageCircles(circles: readonly CircleDef[]): ImessageCircle[] {
  return circles.map((circle) => ({
    key: circle.key,
    label: circle.label,
    color: circle.color ?? builtinCircleColor(circle.key),
  }));
}

/**
 * PROJECT the user's custom starters into the extension snapshot — a plain
 * `string[]`, trimmed / non-empty / de-duped / capped by the shared normalizer so
 * the file the extension reads matches the persisted setting exactly. Templates
 * keep their `{firstname}` token intact; the extension resolves it to the no-name
 * fallback like every other starter.
 */
export function serializeImessageCustomStarters(items: readonly string[]): string[] {
  return normalizeCustomStarters(items);
}

/** A concrete color for a built-in circle key, or a neutral grey fallback. */
function builtinCircleColor(key: string): string {
  const palette = EarthtoneCircleColors as Record<string, { color: string } | undefined>;
  return palette[key]?.color ?? '#9C948A';
}

/**
 * PURE: parse the append-only pending-ops JSON into validated, de-duplicated
 * ops. Tolerates malformed JSON (returns `[]`), ignores non-object/blank
 * entries, and requires either a `personId` or a `newName` (a target).
 *
 * A "pick-existing-circle" op requires a non-empty `circleKey` (and, when
 * `knownCircleKeys` is supplied, one that still exists). A "new-circle" op (one
 * that carries a non-empty `newCircleLabel`) needs no `circleKey` — the label is
 * resolved to a key on apply — so the `circleKey` presence/known checks are
 * skipped for it. De-dupes by target (an existing person id, else the
 * lower-cased typed name) keeping the LAST occurrence so the sender's most
 * recent choice for a given contact wins.
 */
export function drainCircleOps(rawJson: string, knownCircleKeys?: Iterable<string>): CircleOp[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const known = knownCircleKeys ? new Set(knownCircleKeys) : null;
  const byTarget = new Map<string, CircleOp>();

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;

    const newCircleLabel =
      typeof raw.newCircleLabel === 'string' && raw.newCircleLabel.trim()
        ? raw.newCircleLabel.trim()
        : undefined;
    const circleKey = typeof raw.circleKey === 'string' ? raw.circleKey.trim() : '';
    // A new-circle op resolves its key on apply, so it skips the circleKey checks.
    if (!newCircleLabel) {
      if (!circleKey) continue;
      if (known && !known.has(circleKey)) continue;
    }

    const personId =
      typeof raw.personId === 'string' && raw.personId.trim() ? raw.personId.trim() : undefined;
    const newName =
      typeof raw.newName === 'string' && raw.newName.trim() ? raw.newName.trim() : undefined;
    if (!personId && !newName) continue;

    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0;
    const targetFields = personId ? { personId } : { newName };
    const op: CircleOp = newCircleLabel
      ? { ...targetFields, newCircleLabel, at }
      : { ...targetFields, circleKey, at };

    const target = personId ? `id:${personId}` : `name:${newName!.toLowerCase()}`;
    // Delete-then-set so the surviving (last) op also moves to the end.
    byTarget.delete(target);
    byTarget.set(target, op);
  }

  return [...byTarget.values()];
}

/**
 * Defaults used when the extension asks to create a new circle. Mirrors the
 * in-app "New circle" flow (`app/new-circle.tsx`): the first color preset and a
 * 30-day reach-out rhythm, placed as the most-distant ring (just inside the
 * terminal Network group).
 */
const NEW_CIRCLE_DEFAULT_COLOR = CIRCLE_COLOR_PRESETS[0]?.color ?? '#C0714B';
const NEW_CIRCLE_DEFAULT_CADENCE_DAYS = 30;

/**
 * Resolve the circle key an op targets. For a pick-existing op that is just its
 * `circleKey`. For a new-circle op (`newCircleLabel`), reuse an existing circle
 * whose label matches case-insensitively (dedupe — never create a duplicate),
 * else create one with the in-app defaults and return its new key. Returns
 * undefined when nothing usable can be resolved.
 */
async function resolveCircleKey(op: CircleOp): Promise<string | undefined> {
  const label = op.newCircleLabel?.trim();
  if (!label) return op.circleKey?.trim() || undefined;

  const target = label.toLowerCase();
  const existing = getCirclesSync().find(
    (circle) => (circle.label ?? '').trim().toLowerCase() === target,
  );
  if (existing) return existing.key;

  const rings = ringCircles(getCirclesSync());
  const afterKey = rings.length ? rings[rings.length - 1]!.key : null;
  const created = await addCircle({
    label,
    color: NEW_CIRCLE_DEFAULT_COLOR,
    cadenceDays: NEW_CIRCLE_DEFAULT_CADENCE_DAYS,
    afterKey,
  });
  return created ?? undefined;
}

/**
 * Apply a single op to the local DB, reusing the repository:
 *  - resolve the target circle key first (a new-circle op reuses-by-label or
 *    creates one; see `resolveCircleKey`).
 *  - existing (`personId`) → `setCircle(id, circleKey)`.
 *  - new (`newName`) → match an existing person by case-insensitive name and
 *    `setCircle` if found, else `createManualPerson({ name, circle })` so the
 *    brand-new person lands directly in the chosen circle (locked).
 */
export async function applyCircleOp(op: CircleOp): Promise<void> {
  const circleKey = await resolveCircleKey(op);
  if (!circleKey) return;

  if (op.personId) {
    await setCircle(op.personId, circleKey);
    return;
  }
  if (!op.newName) return;

  const target = op.newName.trim().toLowerCase();
  const people = await listPeople();
  const match = people.find((person) => (person.name ?? '').trim().toLowerCase() === target);
  if (match) {
    await setCircle(match.id, circleKey);
  } else {
    await createManualPerson({ name: op.newName, circle: circleKey });
  }
}

/** The shared App Group container directory, or null when it can't be resolved. */
function sharedContainer(): Directory | null {
  if (Platform.OS !== 'ios') return null;
  try {
    const containers = Paths.appleSharedContainers;
    return containers?.[APP_GROUP_ID] ?? null;
  } catch {
    return null;
  }
}

/** A `File` handle for `name` inside the shared container, or null. */
function sharedFile(name: string): File | null {
  const dir = sharedContainer();
  if (!dir) return null;
  try {
    return new File(dir, name);
  } catch {
    return null;
  }
}

/** Best-effort overwrite of a shared JSON file (creates it if missing). */
function writeSharedJson(name: string, data: unknown): void {
  const file = sharedFile(name);
  if (!file) return;
  try {
    if (!file.exists) file.create({ intermediates: true });
    file.write(JSON.stringify(data));
  } catch {
    // Best-effort — never surface a write failure to the caller.
  }
}

/** Best-effort delete of a shared file. */
function deleteSharedFile(name: string): void {
  const file = sharedFile(name);
  if (!file) return;
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort.
  }
}

/**
 * Write the lean contact snapshot to the shared container. Best-effort and
 * native-only — a no-op on web and swallows any error.
 */
export async function writeImessageContacts(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const people = await listPeople();
    writeSharedJson(IMESSAGE_CONTACTS_FILE, serializeImessageContacts(people));
  } catch {
    // Best-effort.
  }
}

/**
 * Write the circle registry snapshot to the shared container. Best-effort and
 * native-only.
 */
export async function writeImessageCircles(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const circles = await listCircles();
    writeSharedJson(IMESSAGE_CIRCLES_FILE, serializeImessageCircles(circles));
  } catch {
    // Best-effort.
  }
}

/**
 * Write the user's custom starters to the shared container so the extension can
 * append them as a "Custom" category. Pass the fresh list right after a mutation
 * (the settings write is async, so reading it back could race); omit it to read
 * the currently persisted value (used by the foreground sync). Best-effort and
 * native-only — a no-op on web and swallows any error.
 */
export async function writeImessageCustomStarters(items?: readonly string[]): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const list = items ?? parseCustomStarters(await getSetting(CONVERSATION_STARTERS_CUSTOM_KEY));
    writeSharedJson(IMESSAGE_CUSTOM_STARTERS_FILE, serializeImessageCustomStarters(list));
  } catch {
    // Best-effort.
  }
}

/**
 * Read the extension's pending-ops file, apply each op (match-or-create) against
 * the local DB, then clear the file so ops are never re-applied. Ops whose
 * `circleKey` no longer exists in the registry are dropped. Best-effort and
 * native-only.
 */
export async function drainPendingImessageCircleOps(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const file = sharedFile(IMESSAGE_PENDING_OPS_FILE);
    if (!file || !file.exists) return;

    const raw = await file.text();
    const circles = await listCircles();
    const ops = drainCircleOps(
      raw,
      circles.map((circle) => circle.key),
    );
    for (const op of ops) {
      try {
        await applyCircleOp(op);
      } catch {
        // Skip a single bad op; keep applying the rest.
      }
    }
    // Clear the queue (leave a valid empty array so the extension's reader/
    // appender keeps working) once every op has been applied.
    try {
      file.write('[]');
    } catch {
      // Best-effort.
    }
  } catch {
    // Best-effort.
  }
}

/** Remove the contact snapshot from the shared container (logout / clear-data). */
export function clearImessageContacts(): void {
  if (Platform.OS === 'web') return;
  deleteSharedFile(IMESSAGE_CONTACTS_FILE);
}

/** Remove the circle snapshot from the shared container (logout / clear-data). */
export function clearImessageCircles(): void {
  if (Platform.OS === 'web') return;
  deleteSharedFile(IMESSAGE_CIRCLES_FILE);
}

/** Remove the custom-starters snapshot from the shared container (logout / clear-data). */
export function clearImessageCustomStarters(): void {
  if (Platform.OS === 'web') return;
  deleteSharedFile(IMESSAGE_CUSTOM_STARTERS_FILE);
}
