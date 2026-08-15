import { normalizeLinkedinUrl } from '@/lib/linkedin';

import type { BirthdayValue } from '@/data/types';

/**
 * Desktop-facing WRITE bridge logic (pure + orchestration; no `window`, no React).
 *
 * The Electron desktop shell runs an in-app MCP server (in its plain-Node main process). Its
 * `create_friend` / `update_friend` MCP tools cannot touch the database directly — main is the
 * single sql.js owner and the real normalization (phone → E.164, email normalization, name →
 * initials, birthday reschedule) lives in this TypeScript app. So the shell forwards each write
 * INTO the embedded app view (via `webContents.executeJavaScript` against the `window.__dunbar*`
 * hooks registered by {@link file://./../components/DesktopWriteBridge.tsx}), which calls the real
 * repository functions here. This mirrors the read-side `__dunbarImportCsv` / `__dunbarSyncDevices`
 * bridges.
 *
 * SEMANTICS — FILL-EMPTY-ONLY: on `update_friend`, a field is written only when the person's
 * current value is empty, UNLESS the caller passes `overwrite: true`. This makes an assistant-driven
 * write safe by default (it can enrich a sparse contact but never silently clobbers data the user
 * already has). `create_friend` has nothing to overwrite, so every provided field is applied.
 *
 * TESTABILITY: all repository access is injected via {@link WriteRepo}, so the decision logic can be
 * unit-tested with fakes and no database. The `window` registration stays thin (the React component).
 */

/** Birthday as accepted over the bridge — `year` optional (defaults to null, an unknown year). */
export type BirthdayInput = { month: number; day: number; year?: number | null };

export type CreateFriendInput = {
  name: string;
  phone?: string;
  email?: string;
  mailingAddress?: string;
  /** normalized LinkedIn profile URL from the importer (fill-empty; `create` always applies it) */
  linkedinUrl?: string;
  birthday?: BirthdayInput;
  note?: string;
  circle?: string;
  /**
   * Free-form tags to UNION onto the new friend (skills, experience, job title, company,
   * interests). This is how the LinkedIn desktop import tags a connection (its current
   * title + company). Optional — a missing/empty/all-blank list is a safe no-op.
   */
  tags?: string[];
};

export type UpdateFriendInput = {
  id: string;
  phone?: string;
  email?: string;
  mailingAddress?: string;
  /** normalized LinkedIn profile URL from the importer (fill-empty unless `overwrite:true`) */
  linkedinUrl?: string;
  birthday?: BirthdayInput;
  note?: string;
  /** When true, overwrite fields that already have a non-empty value (default: fill-empty-only). */
  overwrite?: boolean;
  /**
   * Free-form tags to UNION onto the friend. Tags are ALWAYS unioned (add-only, deduped
   * case-insensitively) — the `overwrite` gate does not apply, since a union never clobbers.
   * Optional — a missing/empty/all-blank list is a safe no-op.
   */
  tags?: string[];
};

/** The subset of a person the fill-empty gate inspects (note maps to the freeform `contactNote`). */
export type PersonFieldState = {
  phone?: string | null;
  email?: string | null;
  mailingAddress?: string | null;
  linkedinUrl?: string | null;
  contactNote?: string | null;
  birthday?: BirthdayValue | null;
};

/**
 * A family member as accepted over the relationships bridge.
 *
 * `relatedPersonId` is what turns a free-text row into a LINK. Without it the item is written as it
 * always was: a name and a label on the target's card and nothing else. With it, the write goes
 * through `repo.linkRelationship`, which also puts the inverse relationship on the linked person's
 * own card — so linking someone's wife puts them on her card as her husband. `birthday` is ignored
 * for a linked item: a linked relative HAS a card, and their birthday belongs on it.
 */
export type RelationshipBridgeItem = {
  name: string;
  relationship: string;
  birthday?: BirthdayInput;
  relatedPersonId?: string;
};

export type AddRelationshipsInput = {
  id: string;
  relationships: RelationshipBridgeItem[];
};

/** Repository surface this bridge composes — injected so the logic is unit-testable without a DB. */
export type WriteRepo = {
  getPerson: (id: string) => Promise<PersonFieldState | undefined>;
  createManualPerson: (input: {
    name: string;
    phone?: string;
    email?: string;
    circle?: string;
  }) => Promise<string | undefined>;
  setContactDetail: (id: string, field: 'phone' | 'email', value: string) => Promise<void>;
  setMailingAddress: (id: string, value: string) => Promise<void>;
  /** Store the normalized LinkedIn profile URL (the fill-empty gate lives in `updateFriend`). */
  setLinkedinUrl: (id: string, value: string) => Promise<void>;
  setBirthday: (id: string, value: BirthdayValue | null) => Promise<void>;
  setNote: (id: string, note: string) => Promise<void>;
  /**
   * Add one family/relationship row FILL-EMPTY-ONLY (add-if-not-already-present).
   * Resolves `true` when the row was newly added, `false` when an identical
   * (name, relationship) was already present and thus skipped. The repository owns
   * the normalization + dedupe, so the bridge never has to re-implement it.
   */
  addRelationship: (
    id: string,
    input: { name: string; relationship: string; birthday?: BirthdayValue | null; source?: string },
  ) => Promise<boolean>;
  /**
   * LINK an existing person as a family member, writing the reciprocal pair (the forward row on
   * `personId`'s card carrying `relatedPersonId`, and the inverse relationship on the linked person's
   * card). Idempotent. Resolves `'applied'` when a new link was written, `'skipped'` when the
   * identical link was already on file, and `'refused'` when the repository declined it — a
   * self-link, a blank label, or a person id with nothing behind it.
   */
  linkRelationship: (
    personId: string,
    relatedPersonId: string,
    relationship: string,
  ) => Promise<'applied' | 'skipped' | 'refused'>;
  /**
   * UNION a set of tags onto a person (add-only, deduped case-insensitively). Resolves the
   * number of tags NEWLY added (0 when every provided tag was already present). The repository
   * owns the normalization + dedupe, so the bridge never re-implements it.
   */
  addTags: (id: string, tags: string[], source?: string | null) => Promise<number>;
  /**
   * Record that this person's information was changed by something other than the user — surfacing them
   * in "New and Updated" and lighting the Circles "Updated" pill.
   *
   * Needed because a relationship is a row in its own table, not a column on the person, so
   * {@link addRelationships} has no field write to carry the stamps. Everything reaching this bridge is
   * by definition automated (the desktop Assistant calling in), which is exactly the case the pill is
   * for; a manual in-app add goes straight to the repository and never comes through here.
   */
  markInfoFieldsUpdated: (id: string) => Promise<boolean>;
};

/** Fields the bridge can write, in a stable order used for summaries. */
export type WritableField =
  | 'phone'
  | 'email'
  | 'mailingAddress'
  | 'linkedinUrl'
  | 'birthday'
  | 'note'
  | 'tags';

/**
 * The subset of {@link WritableField} that means "their contact information changed" — the strict sense
 * the Circles "Updated" pill communicates. Writing one of these through this bridge lights the pill;
 * writing anything else does not.
 *
 * The four are exactly the fields an answered info request already badges on, so the pill means the
 * same thing however the detail arrived — from the friend themselves, from the Assistant reading a
 * conversation, or from the contact poll noticing a new number.
 *
 * Deliberately EXCLUDED, because each would make the pill say something untrue:
 *   * `note` — the Assistant's own summary of a conversation. That is a record of activity, not of who
 *     they are, and badging it is the exact bug this pill was just narrowed to fix.
 *   * `tags` — the user's filing labels. Their own organizing, not the friend's details.
 *   * `linkedinUrl` — written in bulk by LinkedIn enrichment, and a profile link is not a change in how
 *     you reach or remember someone. It is also the one path that touches hundreds of people at once,
 *     where "everyone is Updated" would say nothing at all.
 */
const BADGE_WORTHY_FIELDS: ReadonlySet<WritableField> = new Set<WritableField>([
  'phone',
  'email',
  'mailingAddress',
  'birthday',
]);

export type FieldOutcome = {
  field: WritableField;
  /** applied = written; skipped = already had a value (fill-empty-only); invalid = bad value ignored. */
  status: 'applied' | 'skipped' | 'invalid';
  reason?: string;
};

export type CreateFriendResult = {
  ok: true;
  id: string;
  name: string;
  fields: FieldOutcome[];
};

export type UpdateFriendResult = {
  ok: true;
  id: string;
  fields: FieldOutcome[];
};

/** Per-relationship outcome mirroring {@link FieldOutcome} (applied/skipped/invalid). */
export type RelationshipOutcome = {
  name: string;
  relationship: string;
  /** applied = added; skipped = an identical (name, relationship) already present; invalid = bad input. */
  status: 'applied' | 'skipped' | 'invalid';
  reason?: string;
  /** True when this row was written as a LINK (reciprocal pair), not as free text. */
  linked?: boolean;
};

export type AddRelationshipsResult = {
  ok: true;
  id: string;
  relationships: RelationshipOutcome[];
};

export type WriteError = { ok: false; error: string };

// ── validation helpers (pure) ──────────────────────────────────────────────────────────────────

/** Trim a possibly-undefined string; returns '' for nullish/blank. */
function clean(value: string | undefined | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Validate a birthday payload. Returns the normalized {@link BirthdayValue} (with `year` coerced to
 * a finite integer or null) when month/day are in range, else `null` (caller marks the field
 * invalid). Mirrors the range check in `repository.infoAnswerUpdates`.
 */
export function normalizeBirthday(input: BirthdayInput | undefined): BirthdayValue | null {
  if (!input || typeof input !== 'object') return null;
  const { month, day, year } = input;
  const monthOk = Number.isInteger(month) && month >= 1 && month <= 12;
  const dayOk = Number.isInteger(day) && day >= 1 && day <= 31;
  if (!monthOk || !dayOk) return null;
  const y = Number.isInteger(year) ? (year as number) : null;
  return { month, day, year: y };
}

/** True when a stored field value counts as "empty" for the fill-empty-only gate. */
function isEmptyValue(value: string | null | undefined): boolean {
  return clean(value) === '';
}

/**
 * Provenance stamped on tags applied THROUGH the write bridge. Every bridge write originates
 * from the desktop importer (the LinkedIn import supplies each connection's title + company),
 * so bridge-applied tags are marked `'linkedin'` — distinct from a manual profile add (NULL).
 */
export const BRIDGE_TAG_SOURCE = 'linkedin' as const;

/**
 * UNION the provided tags onto a person and record ONE {@link FieldOutcome} summarizing the
 * result — shared by create + update. Tags are add-only (never clobber), so there is no
 * fill-empty gate: an `undefined`/empty/all-blank list is a safe no-op (NO outcome pushed).
 * When a non-empty list is provided, the outcome is `applied` if any tag was newly added, or
 * `skipped` ("already present") when every one was already on the person.
 */
async function applyTags(
  id: string,
  tags: string[] | undefined,
  repo: WriteRepo,
  fields: FieldOutcome[],
): Promise<void> {
  if (!Array.isArray(tags)) return;
  const cleaned = tags.map((t) => clean(t)).filter((t) => t !== '');
  if (cleaned.length === 0) return;
  const added = await repo.addTags(id, cleaned, BRIDGE_TAG_SOURCE);
  fields.push(
    added > 0
      ? { field: 'tags', status: 'applied' }
      : { field: 'tags', status: 'skipped', reason: 'already present' },
  );
}

// ── orchestration ───────────────────────────────────────────────────────────────────────────────

/**
 * Create a new friend. Name is required; phone/email/circle flow through `createManualPerson` (which
 * normalizes phone → E.164 and email, and derives initials). The remaining fields (mailing address,
 * birthday, note) are applied via the field setters afterward — the row is brand-new, so there is
 * nothing to overwrite and every provided, valid field is written.
 */
export async function createFriend(
  input: CreateFriendInput,
  repo: WriteRepo,
): Promise<CreateFriendResult | WriteError> {
  const name = clean(input.name);
  if (!name) return { ok: false, error: 'name is required' };

  const phone = clean(input.phone);
  const email = clean(input.email);
  const id = await repo.createManualPerson({
    name,
    phone: phone || undefined,
    email: email || undefined,
    circle: clean(input.circle) || undefined,
  });
  if (!id) return { ok: false, error: 'failed to create person (no database)' };

  const fields: FieldOutcome[] = [];
  if (phone) fields.push({ field: 'phone', status: 'applied' });
  if (email) fields.push({ field: 'email', status: 'applied' });

  const mailingAddress = clean(input.mailingAddress);
  if (mailingAddress) {
    await repo.setMailingAddress(id, mailingAddress);
    fields.push({ field: 'mailingAddress', status: 'applied' });
  }

  const linkedinUrl = normalizeLinkedinUrl(input.linkedinUrl);
  if (linkedinUrl) {
    await repo.setLinkedinUrl(id, linkedinUrl);
    fields.push({ field: 'linkedinUrl', status: 'applied' });
  }

  if (input.birthday !== undefined) {
    const bday = normalizeBirthday(input.birthday);
    if (bday) {
      await repo.setBirthday(id, bday);
      fields.push({ field: 'birthday', status: 'applied' });
    } else {
      fields.push({ field: 'birthday', status: 'invalid', reason: 'month must be 1-12 and day 1-31' });
    }
  }

  const note = clean(input.note);
  if (note) {
    await repo.setNote(id, note);
    fields.push({ field: 'note', status: 'applied' });
  }

  // Tags are unioned last (add-only); a missing/empty list is a safe no-op.
  await applyTags(id, input.tags, repo, fields);

  return { ok: true, id, name, fields };
}

/**
 * Update an existing friend, FILL-EMPTY-ONLY. For each provided field, the person's current value is
 * read first; the field is written only when that value is empty OR `overwrite === true`, otherwise
 * it is skipped. Returns a per-field applied/skipped/invalid summary. A missing id → a clear error.
 */
export async function updateFriend(
  input: UpdateFriendInput,
  repo: WriteRepo,
): Promise<UpdateFriendResult | WriteError> {
  const id = clean(input.id);
  if (!id) return { ok: false, error: 'id is required' };

  const current = await repo.getPerson(id);
  if (!current) return { ok: false, error: `no person found with id "${id}"` };

  const overwrite = input.overwrite === true;
  const fields: FieldOutcome[] = [];

  const applyContact = async (field: 'phone' | 'email', raw: string | undefined) => {
    const value = clean(raw);
    if (!value) return;
    if (!overwrite && !isEmptyValue(current[field])) {
      fields.push({ field, status: 'skipped', reason: 'already set (pass overwrite:true to replace)' });
      return;
    }
    await repo.setContactDetail(id, field, value);
    fields.push({ field, status: 'applied' });
  };

  await applyContact('phone', input.phone);
  await applyContact('email', input.email);

  const mailingAddress = clean(input.mailingAddress);
  if (mailingAddress) {
    if (!overwrite && !isEmptyValue(current.mailingAddress)) {
      fields.push({
        field: 'mailingAddress',
        status: 'skipped',
        reason: 'already set (pass overwrite:true to replace)',
      });
    } else {
      await repo.setMailingAddress(id, mailingAddress);
      fields.push({ field: 'mailingAddress', status: 'applied' });
    }
  }

  const linkedinUrl = normalizeLinkedinUrl(input.linkedinUrl);
  if (linkedinUrl) {
    if (!overwrite && !isEmptyValue(current.linkedinUrl)) {
      fields.push({
        field: 'linkedinUrl',
        status: 'skipped',
        reason: 'already set (pass overwrite:true to replace)',
      });
    } else {
      await repo.setLinkedinUrl(id, linkedinUrl);
      fields.push({ field: 'linkedinUrl', status: 'applied' });
    }
  }

  if (input.birthday !== undefined) {
    const bday = normalizeBirthday(input.birthday);
    if (!bday) {
      fields.push({ field: 'birthday', status: 'invalid', reason: 'month must be 1-12 and day 1-31' });
    } else if (!overwrite && current.birthday != null) {
      fields.push({
        field: 'birthday',
        status: 'skipped',
        reason: 'already set (pass overwrite:true to replace)',
      });
    } else {
      await repo.setBirthday(id, bday);
      fields.push({ field: 'birthday', status: 'applied' });
    }
  }

  const note = clean(input.note);
  if (note) {
    // The freeform note is stored as `contactNote` (repository.setNote); the derived rhythm `note`
    // is NOT the gate here.
    if (!overwrite && !isEmptyValue(current.contactNote)) {
      fields.push({ field: 'note', status: 'skipped', reason: 'already set (pass overwrite:true to replace)' });
    } else {
      await repo.setNote(id, note);
      fields.push({ field: 'note', status: 'applied' });
    }
  }

  // Tags are unioned regardless of `overwrite` (a union never clobbers); missing/empty is a no-op.
  await applyTags(id, input.tags, repo, fields);

  // A birthday or a new number learned automatically is their information changing, so it earns the
  // "Updated" pill on the same terms as a discovered relationship. Only writes count: `applied` means
  // the field was really set, so a fill-empty pass that skipped everything — which is what the contact
  // poll does on almost every run — stays silent instead of re-lighting the pill forever.
  if (fields.some((f) => f.status === 'applied' && BADGE_WORTHY_FIELDS.has(f.field))) {
    await repo.markInfoFieldsUpdated(id);
  }

  return { ok: true, id, fields };
}

/**
 * One LINKED relationship item: both ends must be real, distinct people, and then the repository
 * writes the reciprocal pair. Split out so {@link addRelationships} keeps one statement per item.
 */
async function linkOne(
  id: string,
  relatedPersonId: string,
  name: string,
  relationship: string,
  repo: WriteRepo,
): Promise<RelationshipOutcome> {
  const outcome = { name, relationship, linked: true } as const;
  if (relatedPersonId === id) {
    return { ...outcome, status: 'invalid', reason: 'a person cannot be their own relative' };
  }
  const related = await repo.getPerson(relatedPersonId);
  if (!related) {
    return { ...outcome, status: 'invalid', reason: `no person found with id "${relatedPersonId}"` };
  }
  const result = await repo.linkRelationship(id, relatedPersonId, relationship);
  if (result === 'refused') {
    return { ...outcome, status: 'invalid', reason: 'the link was refused' };
  }
  return result === 'applied'
    ? { ...outcome, status: 'applied' }
    : { ...outcome, status: 'skipped', reason: 'already linked' };
}

/**
 * Add family/relationship rows to an existing friend, FILL-EMPTY-ONLY: each item is added only
 * when an identical (name, relationship) isn't already present — never duplicated. The repository
 * (`repo.addRelationship`) owns the normalization + dedupe and reports whether the row was newly
 * added, so the bridge simply maps that to an applied/skipped outcome. Blank name/relationship
 * items are reported `invalid`. Always RESOLVES (never rejects) so the host reads a clean value.
 *
 * The TARGET PERSON MUST EXIST, exactly as in {@link updateFriend}. Relationships are only ever
 * read back through their owner's card, so a row anchored to an id with no `people` row is written
 * and then invisible forever — the caller gets `ok:true` and the user gets a success toast for
 * data they have silently lost. A synthetic self/"You" id (a display id with no row behind it) is
 * the way that actually happened, so this fails LOUDLY instead: the host reports the write as
 * failed and can tell the user why.
 *
 * An item carrying `relatedPersonId` is a LINK rather than a free-text row: it goes through
 * {@link linkOne} → `repo.linkRelationship`, which writes the reciprocal pair. The same "the target
 * must exist" rule applies to BOTH ends — a link to an id with no `people` row would put an
 * invisible row on a card that isn't there — and a self-link is refused for the same reason the
 * repository refuses it: nobody is their own relative.
 */
export async function addRelationships(
  input: AddRelationshipsInput,
  repo: WriteRepo,
): Promise<AddRelationshipsResult | WriteError> {
  const id = clean(input.id);
  if (!id) return { ok: false, error: 'id is required' };
  if (!Array.isArray(input.relationships)) {
    return { ok: false, error: 'relationships must be an array' };
  }
  const target = await repo.getPerson(id);
  if (!target) return { ok: false, error: `no person found with id "${id}"` };

  const relationships: RelationshipOutcome[] = [];
  for (const item of input.relationships) {
    const name = clean(item?.name);
    const relationship = clean(item?.relationship);
    if (!name || !relationship) {
      relationships.push({
        name,
        relationship,
        status: 'invalid',
        reason: 'name and relationship are required',
      });
      continue;
    }
    const relatedPersonId = clean(item?.relatedPersonId);
    if (relatedPersonId) {
      relationships.push(await linkOne(id, relatedPersonId, name, relationship, repo));
      continue;
    }
    // A birthday is optional; an out-of-range one is dropped (the row is still added without it)
    // rather than rejecting the whole relationship.
    const birthday = item.birthday !== undefined ? normalizeBirthday(item.birthday) : null;
    const added = await repo.addRelationship(id, { name, relationship, birthday });
    relationships.push(
      added
        ? { name, relationship, status: 'applied' }
        : { name, relationship, status: 'skipped', reason: 'already present' },
    );
  }

  // Learning who someone's partner or children are IS learning their information, so a discovered
  // relationship surfaces them in "New and Updated" and lights the "Updated" pill — the same treatment
  // an answered address gets. Gated on at least one row having ACTUALLY been written: a batch that was
  // entirely already-present, invalid, or refused changed nothing, and the pill must never claim
  // otherwise (the truthfulness rule the acknowledgement follows).
  //
  // No burst guard, deliberately. Unlike an outbound message this is cosmetic — a ~1h pill and a
  // New-and-Updated appearance — so a discovery pass lighting up several friends at once is the feature
  // working, not a stampede.
  if (relationships.some((r) => r.status === 'applied')) {
    await repo.markInfoFieldsUpdated(id);
  }

  return { ok: true, id, relationships };
}
