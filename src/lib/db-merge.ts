/**
 * Non-destructive UNION merge of two Dunbar databases ("Sync devices").
 *
 * This is the PURE core behind the single "Sync devices" action. Given a snapshot of the LOCAL
 * device's data and a snapshot PULLED from a peer, it computes the UNION of both databases —
 * deduping people by the EXACT same identity resolution the rest of the app uses (phone / email
 * strong keys, the source-scoped `namesrc:` composite, and the deterministic person `id`), unioning
 * the "permanently deleted" suppression lists, field-merging non-conflicting data, and surfacing the
 * ONLY thing the user is ever asked about: a person who sits in DIFFERENT circles on the two devices.
 *
 * It is intentionally dependency-free (no DB handle, no React, no platform APIs) so it:
 *   - runs identically on the phone (native) and inside the desktop app view (web), and
 *   - is exhaustively unit-testable in isolation.
 *
 * The transport (LAN/QR pull + push-back for convergence) and the apply-to-live-DB step live
 * elsewhere; this module only turns (local, remote, resolution?) into a merged result + the list of
 * circle conflicts to ask about. Applying the SAME merged result on both devices is what makes them
 * converge to an identical database after a sync.
 *
 * REUSE, don't reinvent: identity keys (`identityKeys`), the survivor rank (`mergeRank`), the
 * promote-safe contact-anchor rule (`mergeContactAnchor`), the "more complete name" rule
 * (`isMoreCompleteName`), and the locked-circle tie-break order (`CIRCLE_MERGE_RANK`) all come from
 * the repository so sync behaves exactly like the in-app import/merge.
 */

import type { CircleKey } from '@/constants/theme';
import {
  CIRCLE_MERGE_RANK,
  identityKeys,
  isMoreCompleteName,
  mergeContactAnchor,
  mergeRank,
  parseManualEdits,
} from '@/data/repository';
import type {
  CircleRow,
  ContactPointRow,
  PersonRow,
  PersonTagRow,
  RelationshipRow,
  SettingRow,
  SharedCircleMemberRow,
  SharedCircleRow,
  SuppressedIdentityRow,
  TouchpointRow,
} from '@/data/schema';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { initialsFromName } from '@/lib/format';
import { LOCATION_SOURCE, locationSourceRank } from '@/lib/location-provenance';

/**
 * A transport-agnostic snapshot of everything a device-to-device sync unions. Plain arrays of the
 * Drizzle row shapes (camelCase), so it round-trips through JSON and can be produced from either the
 * phone's live DB or the desktop's sql.js DB without any coupling to a DB handle.
 */
export type DbSnapshot = {
  people: PersonRow[];
  suppressed: SuppressedIdentityRow[];
  touchpoints: TouchpointRow[];
  circles: CircleRow[];
  settings: SettingRow[];
  /**
   * Multi-value contact points (phone/email per person). OPTIONAL so a snapshot
   * from a peer that predates this table (missing field) parses cleanly to an
   * absent list rather than crashing the merge — the union then just carries this
   * device's own points. Present on every current local snapshot.
   */
  contactPoints?: ContactPointRow[];
  /**
   * Family / relationship rows (per person). OPTIONAL for the SAME reason as
   * {@link contactPoints}: a snapshot from a peer that predates this table (missing
   * field) parses cleanly to an absent list rather than crashing the merge — the
   * union then just carries this device's own relationships. Present on every current
   * local snapshot.
   */
  relationships?: RelationshipRow[];
  /**
   * Free-form person tags (skills/experience/job title/company/interests). OPTIONAL for
   * the SAME reason as {@link contactPoints} / {@link relationships}: a snapshot from a peer
   * that predates this table (missing field) parses cleanly to an absent list rather than
   * crashing the merge — the union then just carries this device's own tags. Present on
   * every current local snapshot.
   */
  personTags?: PersonTagRow[];
  /**
   * SHARED-circle REGISTRY rows (`shared_circles`) — the per-circle content KEY
   * (`circleKey`), owner/member role, and op cursor. Carried so the user's OWN paired
   * devices AUTO-JOIN a shared circle one of them created/joined: whichever device holds
   * the circle hands the registry (key included) to the peer over the SAME trusted device-
   * sync channel that already moves the whole DB. Same-user only — phone + desktop share
   * one participant identity (in `settings`), so adopting the peer's row (key + role) is
   * coherent. OPTIONAL so a peer predating this field parses cleanly to an absent list
   * (the union then just keeps this device's own circles). Unioned by
   * {@link mergeSharedCircles} (tombstone-aware, local-wins on collision). The pooled
   * `shared_circle_contributions` are DELIBERATELY still NOT carried here — they ride the
   * full-DB path + the relay op log the newly-joined device re-pulls.
   */
  sharedCircles?: SharedCircleRow[];
  /**
   * SHARED-circle MEMBER rows (`shared_circle_members`) — the roster the board resolves
   * pooled contributions THROUGH (a contribution's `contributorId` → a member's public
   * key). OPTIONAL for the SAME reason as {@link sharedCircles}; unioned by
   * {@link mergeSharedCircleMembers}. Without these an auto-joined circle would have a key
   * but no members, so pooled ops couldn't be verified/attributed.
   */
  sharedCircleMembers?: SharedCircleMemberRow[];
};

/** Which device a value/choice came from. */
export type SyncSide = 'local' | 'remote';

/**
 * One person who is in DIFFERENT circles on the two devices — the ONLY thing "Sync devices" asks the
 * user to resolve. Everything else merges silently.
 */
export type CircleConflict = {
  /** Stable identity key for this merged person, used to key the user's resolution. */
  key: string;
  /** Best display name for the person (most complete of the two). */
  name: string;
  /** The circle this person sits in on THIS device. */
  localCircle: CircleKey;
  /** The circle this person sits in on the OTHER device. */
  remoteCircle: CircleKey;
  /** Which side(s) the user had explicitly pinned (circleLocked), if any. */
  locked: SyncSide | 'both' | null;
  /**
   * The side this sync will use UNLESS the user overrides it, when it can be decided without asking
   * (exactly one side locked). `null` when genuinely ambiguous (neither or both locked) — those are
   * the conflicts the UI must make the user choose.
   */
  suggested: SyncSide | null;
};

/**
 * The user's circle choices, keyed by {@link CircleConflict.key} → keep that side's circle. A reserved
 * {@link CIRCLE_RESOLUTION_ALL} (`'*'`) key expresses a GLOBAL "use this device's grouping for
 * everyone": it forces EVERY circle disagreement to that side — including people the OTHER device had
 * pinned (`circleLocked`), which a one-side lock would otherwise silently keep. A per-person key always
 * beats the global default.
 */
export type CircleResolution = Record<string, SyncSide>;

/**
 * Reserved {@link CircleResolution} key for a GLOBAL device preference ("Use this device for all").
 * Not a real conflict key (conflict keys are `phone:`/`email:`/`namesrc:`/`id:` strings), so it can
 * never collide with a per-person choice.
 */
export const CIRCLE_RESOLUTION_ALL = '*' as const;

/** The outcome of a union merge: the merged snapshot plus the conflicts the user should resolve. */
export type MergeResult = {
  merged: DbSnapshot;
  /**
   * EVERY circle disagreement the two devices had (a person in different circles on each). All of them
   * are surfaced so the user can see + override, INCLUDING people one device had pinned — those used to
   * be silently auto-resolved to the pinned side and hidden, so the resolver never appeared. Each
   * carries a `suggested` default (the pinned side, when exactly one side is locked) so accepting is
   * one tap. A conflict is dropped from this list only once the user has ANSWERED it (per-person pick or
   * a global "use this device for all").
   */
  conflicts: CircleConflict[];
  /** Human-facing counts for the summary the UI shows after a sync. */
  stats: MergeStats;
};

export type MergeStats = {
  peopleLocal: number;
  peopleRemote: number;
  peopleMerged: number;
  /** people that existed on only one side and were carried over */
  peopleAdded: number;
  /**
   * NEW people imported FROM the other device — present in the remote snapshot but not already on this
   * device (remote-only identity groups). A strict subset of `peopleAdded` (which also counts
   * local-only people); this is the count the post-sync summary headlines ("N new people imported").
   */
  peopleImported: number;
  /** identity groups where both sides contributed (deduped) — existing people enriched by the merge */
  peopleDeduped: number;
  suppressedMerged: number;
  touchpointsMerged: number;
  /** notes preserved by concatenation because both sides had a different non-empty note */
  notesConcatenated: number;
  /** people who sat in DIFFERENT circles on the two devices (the set the resolver is about) */
  circleDifferences: number;
  /** of {@link circleDifferences}, how many ended up with THIS device's (local) circle */
  circlesKeptLocal: number;
  /** of {@link circleDifferences}, how many ended up with the OTHER device's (remote) circle */
  circlesFromRemote: number;
};

/** Separator used when BOTH devices have a different, non-empty note and we must keep both. */
export const NOTE_MERGE_SEPARATOR = '\n\n— synced —\n\n';

/** A person tagged with the side it came from, so the merge can honor per-side lock/recency. */
type SidedPerson = { side: SyncSide; row: PersonRow };

/**
 * Identity keys used to GROUP the same person across the two devices. Beyond the app's usual
 * phone/email/name/namesrc keys, we add the deterministic person `id`: the same person imported on
 * both devices generally shares an id (`imp_<basis>`, contacts id, …), so grouping on it makes a
 * re-sync idempotent and dedupes rows that carry no phone/email at all.
 */
function groupingKeys(row: PersonRow): string[] {
  // Strong keys (phone/email) + the source-scoped `namesrc:` composite ONLY — the SAME keys the app
  // uses to re-hide/re-import safely. The bare `name:` key is deliberately excluded: names are not
  // unique, so grouping on a shared name would wrongly fuse two DIFFERENT same-name people (the app
  // never auto-merges on name alone either). The deterministic person `id` is added so the same row
  // synced on both devices dedupes and a re-sync is idempotent.
  const keys = identityKeys({
    phone: row.phone,
    email: row.email,
    name: row.name,
    source: row.source,
  }).filter((k) => !k.startsWith('name:'));
  keys.push(`id:${row.id}`);
  return keys;
}

/**
 * Union-find over every person from both devices, connected by any shared {@link groupingKeys} key.
 * Returns the connected components — each is one real person contributed by one or both devices.
 */
function groupByIdentity(all: SidedPerson[]): SidedPerson[][] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) as number;
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur) as number;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  all.forEach((_, i) => parent.set(i, i));
  const keyToIndex = new Map<string, number>();
  all.forEach((sp, i) => {
    for (const key of groupingKeys(sp.row)) {
      const seen = keyToIndex.get(key);
      if (seen === undefined) keyToIndex.set(key, i);
      else union(seen, i);
    }
  });

  const groups = new Map<number, SidedPerson[]>();
  all.forEach((sp, i) => {
    const root = find(i);
    const bucket = groups.get(root);
    if (bucket) bucket.push(sp);
    else groups.set(root, [sp]);
  });
  return [...groups.values()];
}

/**
 * A "fields last edited" stamp for a person, used only to break a tie when BOTH sides carry a
 * different non-empty value for the SAME field (so we never silently drop the fresher edit). Uses
 * the assistant info-update stamp (the moment contact FIELDS were last written) when present, else
 * created-at. Deliberately NOT `lastContactAt` — that tracks messaging recency, not field edits, and
 * would mask a genuine profile edit behind an unrelated recent message.
 */
function recencyOf(row: PersonRow): number {
  return Math.max(row.infoUpdatedAt ?? 0, row.createdAt ?? 0);
}

/** Epoch-ms of the user's last MANUAL edit of `field` on this row, or undefined if none. */
function manualStamp(row: PersonRow, field: string): number | undefined {
  return parseManualEdits(row.manualEditedAt)[field];
}

/**
 * Which side owns a conflicting field. A MANUAL edit is authoritative: it beats a
 * non-manual (imported/enriched) value on the peer REGARDLESS of row recency — this
 * is the whole point of A2, since a stale re-import can sit on a fresher-created row
 * and would otherwise win plain-recency LWW. Two manual edits → the later one wins;
 * two non-manual values → fall back to the existing `recencyOf` LWW. Returns true
 * when `row` should win over `out`.
 */
function rowWinsField(out: PersonRow, row: PersonRow, field: string): boolean {
  const outManual = manualStamp(out, field);
  const rowManual = manualStamp(row, field);
  if (rowManual != null && outManual == null) return true;
  if (outManual != null && rowManual == null) return false;
  if (outManual != null && rowManual != null) return rowManual > outManual;
  return recencyOf(row) > recencyOf(out);
}

/**
 * Union two `manual_edited_at` JSON maps, keeping the LATEST stamp per field, so the
 * survivor carries every device's manual-edit provenance forward (subsequent syncs and
 * re-imports keep protecting the edited field). Returns a JSON string or null when empty.
 */
function mergeManualEditMaps(a: string | null, b: string | null): string | null {
  const merged: Record<string, number> = { ...parseManualEdits(a) };
  for (const [field, ts] of Object.entries(parseManualEdits(b))) {
    if (merged[field] == null || ts > merged[field]) merged[field] = ts;
  }
  return Object.keys(merged).length ? JSON.stringify(merged) : null;
}

/**
 * Field-merge one identity group into a single survivor row, WITHOUT deciding the circle (that's the
 * conflict step). Non-conflicting data is unioned; when both sides differ on a single-valued field we
 * keep the fresher side's value (never drop data); notes that differ on both sides are preserved by
 * concatenation. Booleans OR together; counters take the max; the contact anchor uses the shared
 * promote-safe rule.
 */
function mergeGroupFields(
  group: SidedPerson[],
  onNoteConcat: () => void,
): PersonRow {
  // Survivor: strongest by mergeRank, deterministic id tie-break — same as the in-app merge.
  let survivor = group[0].row;
  for (const { row } of group) {
    const cmp = mergeRank(row) - mergeRank(survivor);
    if (cmp > 0 || (cmp === 0 && row.id < survivor.id)) survivor = row;
  }

  const out: PersonRow = { ...survivor };
  for (const { row } of group) {
    if (row.id === survivor.id && row === survivor) continue;
    out.emailCount = Math.max(out.emailCount, row.emailCount);
    out.messageCount = Math.max(out.messageCount, row.messageCount);
    out.repsTexts = Math.max(out.repsTexts, row.repsTexts);
    out.repsCalls = Math.max(out.repsCalls, row.repsCalls);
    out.repsInPerson = Math.max(out.repsInPerson, row.repsInPerson);
    out.score = Math.max(out.score, row.score);

    const anchor = mergeContactAnchor(out, row);
    out.lastContactAt = anchor.lastContactAt;
    out.contactAnchorReal = anchor.contactAnchorReal;
    out.anchorPhaseZero = anchor.anchorPhaseZero;

    // The anchor a demote stashed aside (see `demoteContactAnchors`). The survivor spread above would
    // silently drop it whenever the OTHER side is the one holding it — which is exactly the case that
    // matters, since the device that has already run the destructive build has nothing stashed and the
    // one that hasn't is the only place the real date still exists. Keep the newest stashed date and
    // OR the phase flag, mirroring `mergeContactAnchor`, so `restoreDemotedContactAnchors` can still
    // undo the demote after a sync. (`?? null` tolerates a peer on a build predating these columns.)
    out.demotedLastContactAt = maxNullable(
      out.demotedLastContactAt ?? null,
      row.demotedLastContactAt ?? null,
    );
    out.demotedAnchorPhaseZero = maxNullable(
      out.demotedAnchorPhaseZero ?? null,
      row.demotedAnchorPhaseZero ?? null,
    );

    out.inContacts = out.inContacts || row.inContacts ? 1 : 0;
    out.circleLocked = out.circleLocked || row.circleLocked ? 1 : 0;

    // Deletion vs restore is settled by WHICHEVER THE USER DID LAST, not by
    // "hidden anywhere wins" — see `resolveHiddenState`. Fold the raw evidence
    // here (was anyone hiding them; the newest stamp of each kind) and decide
    // once, after the whole group is in, so the answer can't depend on the order
    // rows are visited. `?? null` tolerates a peer on a build predating either
    // column, which lands on the fail-safe hidden branch.
    out.hidden = out.hidden || row.hidden ? 1 : 0;
    out.hiddenAt = maxNullable(out.hiddenAt ?? null, row.hiddenAt ?? null);
    out.restoredAt = maxNullable(out.restoredAt ?? null, row.restoredAt ?? null);

    // Name: a MANUAL rename is authoritative over the peer (A2) — a user who fixed a
    // name in Dunbar must not have it reverted by a peer's imported/auto value. When
    // exactly one side manually edited the name, that side wins; otherwise fall back to
    // the "most complete name" rule (real first+last beats a lone token).
    const outNameManual = manualStamp(out, 'name') != null;
    const rowNameManual = manualStamp(row, 'name') != null;
    if (rowNameManual && !outNameManual) {
      out.name = row.name;
      out.initials = initialsFromName(row.name);
    } else if (!(outNameManual && !rowNameManual) && isMoreCompleteName(row.name, out.name)) {
      out.name = row.name;
      out.initials = initialsFromName(row.name);
    }

    // Union/fill single-valued contact fields; when both differ, keep the fresher side's value.
    out.photoUri = mergeScalar(out, row, 'photoUri');
    // The inline thumbnail follows the same rule, which happens to be exactly what this derived field
    // wants: PRESENT BEATS ABSENT on either side. Unlike a photo or a note it carries no user intent —
    // both devices derive it from the same picture, so the sides aren't really in conflict; one has
    // simply computed it and the other hasn't. Taking the present one is the whole point of the
    // feature: a desktop, which holds no image files and can't encode one, receives working avatars
    // from the phone. `mergeScalar` also treats the empty-string "couldn't encode" marker as absent,
    // so a real thumbnail always wins over a device's failed attempt.
    out.photoThumb = mergeScalar(out, row, 'photoThumb');
    out.email = mergeScalar(out, row, 'email');
    out.phone = mergeScalar(out, row, 'phone');
    // Address is MANUAL-AWARE via mergeScalar → rowWinsField: when both sides
    // have a different non-empty address, the manually-stamped side wins over an
    // imported one (a website answer stamps `manual_edited_at.mailingAddress`, so
    // a friend-provided address is protected too); otherwise fill-empty / fresher.
    out.mailingAddress = mergeScalar(out, row, 'mailingAddress');
    // LinkedIn URL: same fill-empty / fresher-wins rule as email/phone/address (never clobbers a set value).
    out.linkedinUrl = mergeScalar(out, row, 'linkedinUrl');

    // Birthday: prefer whichever side actually has month+day; if both differ, keep the fresher.
    const outHasBday = out.birthdayMonth != null && out.birthdayDay != null;
    const rowHasBday = row.birthdayMonth != null && row.birthdayDay != null;
    if (!outHasBday && rowHasBday) {
      out.birthdayMonth = row.birthdayMonth;
      out.birthdayDay = row.birthdayDay;
      out.birthdayYear = row.birthdayYear;
    } else if (outHasBday && rowHasBday && rowWinsField(out, row, 'birthday')) {
      out.birthdayMonth = row.birthdayMonth;
      out.birthdayDay = row.birthdayDay;
      out.birthdayYear = row.birthdayYear;
    }

    // Notes: prefer non-empty; if BOTH sides have a different non-empty note, PRESERVE BOTH by
    // concatenation rather than lose one (the fresher one leads).
    // contactNote is the manually-editable note (setNote): let a manual edit lead the
    // concatenation ordering so the user's text comes first (data is never dropped —
    // both notes are preserved either way).
    out.contactNote = mergeNote(
      out.contactNote,
      row.contactNote,
      Math.max(manualStamp(out, 'contactNote') ?? 0, recencyOf(out)),
      Math.max(manualStamp(row, 'contactNote') ?? 0, recencyOf(row)),
      onNoteConcat,
    );
    out.note = mergeNote(out.note, row.note, recencyOf(out), recencyOf(row), onNoteConcat);
    out.noteTone = out.noteTone ?? row.noteTone ?? null;

    // Carry every device's manual-edit provenance onto the survivor (latest stamp per
    // field) so protection persists through subsequent syncs and re-imports.
    out.manualEditedAt = mergeManualEditMaps(out.manualEditedAt, row.manualEditedAt);

    // Keep the most informative created-at / entered-new / info-updated stamps.
    out.createdAt = Math.min(out.createdAt || row.createdAt, row.createdAt || out.createdAt);
    out.enteredNewAt = maxNullable(out.enteredNewAt, row.enteredNewAt);
    out.infoUpdatedAt = maxNullable(out.infoUpdatedAt, row.infoUpdatedAt);
    // Independent friend-update REQUEST-completion stamp (backs the desktop "Recently updated"
    // section). Same keep-the-newest rule as info_updated_at so a dedup merge never drops the
    // request-answer stamp held only by the losing identity.
    out.infoRequestAnsweredAt = maxNullable(out.infoRequestAnsweredAt, row.infoRequestAnsweredAt);
    // Independent INFORMATION-FIELD change stamp (backs the Circles "Updated" pill). Same
    // keep-the-newest rule, for the same reason: a friend's answer landing on the losing identity of a
    // dedup merge must still be reflected on the survivor.
    out.infoFieldsUpdatedAt = maxNullable(out.infoFieldsUpdatedAt, row.infoFieldsUpdatedAt);
    // Upgrade a generic 'import' origin to a more specific one; never clobber a specific source.
    if (out.source === 'import' && row.source && row.source !== 'import') out.source = row.source;
  }

  // Normalize before deciding: a single-row group never enters the loop above, so
  // a row straight off a peer that predates either column still carries
  // `undefined` here. Settling on null keeps the row a clean write and the
  // comparison total.
  out.hiddenAt = out.hiddenAt ?? null;
  out.restoredAt = out.restoredAt ?? null;

  // Decided once, on the fully folded evidence, so it cannot depend on the order
  // the group was walked. `out.hidden` at this point means "someone was hiding
  // them"; the stamps are the group-wide maxima gathered above.
  out.hidden = resolveHiddenState(out.hidden === 1, out.hiddenAt, out.restoredAt);
  return out;
}

/** Merge a nullable single-valued string field: prefer non-empty; if both differ, keep the fresher. */
function mergeScalar(
  out: PersonRow,
  row: PersonRow,
  field: 'photoUri' | 'photoThumb' | 'email' | 'phone' | 'mailingAddress' | 'linkedinUrl',
): string | null {
  const a = out[field];
  const b = row[field];
  const an = a?.trim() ? a : null;
  const bn = b?.trim() ? b : null;
  if (an && bn && an !== bn) return rowWinsField(out, row, field) ? bn : an;
  return an ?? bn;
}

/** Merge a nullable note: prefer non-empty; if both non-empty & differ, keep BOTH (fresher first). */
function mergeNote(
  a: string | null,
  b: string | null,
  recencyA: number,
  recencyB: number,
  onConcat: () => void,
): string | null {
  const an = a?.trim() ? a.trim() : null;
  const bn = b?.trim() ? b.trim() : null;
  if (an && bn) {
    if (an === bn) return an;
    onConcat();
    return recencyB > recencyA ? `${bn}${NOTE_MERGE_SEPARATOR}${an}` : `${an}${NOTE_MERGE_SEPARATOR}${bn}`;
  }
  return an ?? bn;
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * Decide whether a merged person is hidden, by comparing the user's LATEST
 * INTENT on either device rather than letting a deletion win unconditionally.
 *
 * The problem this solves: a deletion is durable state (`hidden = 1` plus
 * tombstone rows) while a restore used to be merely the ABSENCE of that state.
 * A union merge cannot tell "never deleted" from "deliberately undeleted", so
 * the peer's stale `hidden = 1` always won and every restore silently
 * evaporated on the next sync.
 *
 * The rule, in order:
 *  1. Nobody hidden on either side ⇒ visible. (Unchanged.)
 *  2. No `restoredAt` anywhere in the group ⇒ HIDDEN. This is the fail-safe, and
 *     it is the ONLY branch a pre-restoredAt peer can reach: `restored_at` is
 *     never backfilled and never written by an import, so every person hidden
 *     before this column shipped — and everyone an old peer knows about — takes
 *     exactly the behaviour they had before. An old peer can never resurrect.
 *  3. A restore, but no dated deletion to weigh it against ⇒ visible. An undated
 *     `hidden = 1` predates the `hidden_at` column, so it necessarily predates
 *     any `restoredAt`, which could only have been written later still.
 *  4. Otherwise the newer stamp wins, ties going to HIDDEN. Ties are vanishingly
 *     unlikely (same millisecond) and resolving them toward hidden keeps the
 *     function fail-safe and total.
 *
 * SYMMETRY / CONVERGENCE: every input is a commutative fold over the group —
 * `hidden` via OR, both stamps via {@link maxNullable} — so the arguments are
 * identical whichever device runs the merge and whatever order it walks the
 * group in. The body is then pure arithmetic on those three values. Swapping
 * local and remote cannot change the result, which is what makes the two devices
 * converge. It is also idempotent: re-merging a merged row folds the same
 * maxima and recomputes the same flag, so syncing twice cannot oscillate.
 */
export function resolveHiddenState(
  eitherHidden: boolean,
  hiddenAt: number | null,
  restoredAt: number | null,
): number {
  if (!eitherHidden) return 0;
  if (restoredAt == null) return 1;
  if (hiddenAt == null) return 0;
  return restoredAt > hiddenAt ? 0 : 1;
}

/** The circle decision for a merged group: the chosen circle, its lock, the carried stamp, and — only
 *  for a genuinely undecidable legacy disagreement — the {@link CircleConflict} to surface. */
type CircleDecision = {
  circle: CircleKey;
  circleLocked: 0 | 1;
  /** The winning side's `circleUpdatedAt`, carried onto the survivor so future merges keep converging. */
  circleUpdatedAt: number | null;
  conflict?: CircleConflict;
};

/**
 * Decide the circle for a merged group by LAST-WRITE-WINS on the manual-move stamp `circleUpdatedAt`.
 *
 * The product intent is "never ask": a cross-device circle disagreement is resolved SILENTLY by
 * whichever side moved the contact most recently. A missing/NULL `circleUpdatedAt` is treated as
 * −Infinity ("oldest"), so a present stamp ALWAYS beats an absent one — a legacy row that never moved
 * since upgrade LOSES to a real move on the other device, and one re-move on EITHER device self-heals
 * the pair (both devices need not move).
 *
 * Decision table when both rows exist and their circles DIFFER:
 *   1. Both sides stamped, stamps differ            → greater stamp wins (silent, no conflict).
 *   2. Exactly one side stamped                     → the stamped side wins (silent, no conflict);
 *                                                      the NULL side is "oldest".
 *   3. Both NULL, or the two stamps are exactly equal → fall back to today's DETERMINISTIC default and
 *      surface the disagreement as a legacy {@link CircleConflict} (one-side-locked → that side; both
 *      locked → innermost; neither → innermost too, left unpinned). This is the ONLY branch that can
 *      still prompt, and only
 *      for pure-legacy rows that have never been re-moved since the upgrade.
 *
 * Determinism/convergence: cases 1–2 pick the winner from the DATA (the larger stamp), independent of
 * which snapshot is labelled "local", so both devices compute the identical survivor (circle + stamp).
 * Case 3 reuses the pre-existing symmetric default. An EXPLICIT user resolution still overrides
 * everything (a per-person pick, then the global "use this device for all").
 */
function resolveCircle(
  group: SidedPerson[],
  survivorName: string,
  resolution: CircleResolution | undefined,
): CircleDecision {
  const local = group.find((g) => g.side === 'local')?.row;
  const remote = group.find((g) => g.side === 'remote')?.row;

  // Only-one-side people: no conflict, keep their circle + stamp as-is.
  if (!local || !remote) {
    const only = (local ?? remote) as PersonRow;
    return {
      circle: only.circle,
      circleLocked: only.circleLocked ? 1 : 0,
      circleUpdatedAt: only.circleUpdatedAt ?? null,
    };
  }
  if (local.circle === remote.circle) {
    // Agree on the circle — carry the fresher stamp (symmetric max) so a later merge still converges.
    return {
      circle: local.circle,
      circleLocked: local.circleLocked || remote.circleLocked ? 1 : 0,
      circleUpdatedAt: maxNullable(local.circleUpdatedAt ?? null, remote.circleUpdatedAt ?? null),
    };
  }

  // Circles differ. An EXPLICIT user choice still wins over everything — a per-person pick, then the
  // GLOBAL "use this device for all". We compute the conflict descriptor first so an override can carry
  // it (the caller uses it only for stats; it's not pushed to `conflicts` once answered).
  const localLocked = local.circleLocked === 1;
  const remoteLocked = remote.circleLocked === 1;
  const key = conflictKey(group);
  const locked: CircleConflict['locked'] = localLocked && remoteLocked ? 'both' : localLocked ? 'local' : remoteLocked ? 'remote' : null;
  const suggested: SyncSide | null = localLocked !== remoteLocked ? (localLocked ? 'local' : 'remote') : null;
  const conflict: CircleConflict = {
    key,
    name: survivorName,
    localCircle: local.circle,
    remoteCircle: remote.circle,
    locked,
    suggested,
  };

  const forced = resolution?.[key] ?? resolution?.[CIRCLE_RESOLUTION_ALL];
  if (forced === 'local' || forced === 'remote') {
    const chosen = forced === 'local' ? local : remote;
    return { circle: chosen.circle, circleLocked: 1, circleUpdatedAt: chosen.circleUpdatedAt ?? null, conflict };
  }

  // INTAKE IS THE LOWEST-PRIORITY PLACEMENT (root-cause hardening). When the two sides disagree and
  // exactly one is the intake ("New") circle while the other is a REAL circle, the real placement wins
  // OUTRIGHT — regardless of lock flags or timestamps. This is what stops a sync from ever pulling an
  // already-sorted contact back into intake: the foreground new-contact detector can mint an intake row
  // for a contact the identity merge then recognizes as an existing, already-filed person, and an
  // unstamped (or even locked) intake placement must not out-vote where the user actually put them.
  // Resolved SILENTLY (no conflict surfaced), like the last-write-wins branch below. SYMMETRIC and
  // DETERMINISTIC: the winner is chosen from the DATA (which side is intake), not the local/remote
  // label, so both devices compute the identical survivor and converge. The real side's own lock +
  // stamp are carried through unchanged, so an auto-sorted row stays unpinned and a re-sync is
  // idempotent. Real-vs-real conflicts (below) and new-vs-new (the equal-circle branch above) are
  // deliberately untouched.
  const localIntake = local.circle === INTAKE_CIRCLE_KEY;
  const remoteIntake = remote.circle === INTAKE_CIRCLE_KEY;
  if (localIntake !== remoteIntake) {
    const real = localIntake ? remote : local;
    return {
      circle: real.circle,
      circleLocked: real.circleLocked ? 1 : 0,
      circleUpdatedAt: real.circleUpdatedAt ?? null,
    };
  }

  // LAST-WRITE-WINS (cases 1 & 2). NULL is treated as −Infinity, so any present stamp beats an absent
  // one. Decidable whenever the two effective values differ — i.e. NOT (both NULL) and NOT (equal).
  const localTs = local.circleUpdatedAt ?? null;
  const remoteTs = remote.circleUpdatedAt ?? null;
  const localValue = localTs ?? -Infinity;
  const remoteValue = remoteTs ?? -Infinity;
  if (localValue !== remoteValue) {
    const winner = localValue > remoteValue ? local : remote;
    // The winning move was manual, so keep the row pinned; carry the winner's (non-null) stamp. NO
    // conflict is surfaced — this is applied silently on both devices.
    return { circle: winner.circle, circleLocked: 1, circleUpdatedAt: winner.circleUpdatedAt ?? null };
  }

  // Case 3 — undecidable by timestamp (both NULL, or equal stamps): fall back to the pre-existing
  // DETERMINISTIC default and SURFACE the legacy conflict. Determinism is preserved byte-for-byte:
  //   - exactly one side locked → that (pinned) side,
  //   - both locked            → the innermost circle (never demote a pinned person),
  //   - neither locked         → the innermost circle too (symmetric auto-resolve), left UNPINNED.
  if (localLocked !== remoteLocked) {
    const chosen = localLocked ? local : remote;
    return { circle: chosen.circle, circleLocked: 1, circleUpdatedAt: chosen.circleUpdatedAt ?? null, conflict };
  }
  if (locked === 'both') {
    const inner =
      CIRCLE_MERGE_RANK[local.circle] <= CIRCLE_MERGE_RANK[remote.circle] ? local : remote;
    return { circle: inner.circle, circleLocked: 1, circleUpdatedAt: inner.circleUpdatedAt ?? null, conflict };
  }
  // Neither side locked and undecidable by timestamp: resolve with the SAME deterministic, symmetric
  // tiebreak the both-locked branch uses — the inner (lower CIRCLE_MERGE_RANK) circle wins — instead of
  // the old non-symmetric "keep local", which let each device keep its own answer so the pair NEVER
  // converged. Kept UNPINNED (circleLocked: 0): neither side pinned, so this is an auto-resolution, not
  // a user pin (pinning would change behavior for auto-sorted rows). Distinct circle keys always carry
  // distinct ranks, but guard the (here-impossible) equal-rank case with a stable tiebreak on the circle
  // KEY so the choice can never fall back to an asymmetric local-vs-remote pick. `circleUpdatedAt` is
  // equal/NULL on both sides in this branch, so the chosen side's stamp is byte-identical whichever side
  // is "local" — both devices produce the same survivor and converge.
  const localRank = CIRCLE_MERGE_RANK[local.circle];
  const remoteRank = CIRCLE_MERGE_RANK[remote.circle];
  const inner =
    localRank !== remoteRank
      ? localRank < remoteRank
        ? local
        : remote
      : local.circle <= remote.circle
        ? local
        : remote;
  return { circle: inner.circle, circleLocked: 0, circleUpdatedAt: inner.circleUpdatedAt ?? null, conflict };
}

/** A stable key for a conflict/resolution: the first grouping key of the survivor, else the id. */
function conflictKey(group: SidedPerson[]): string {
  let survivor = group[0].row;
  for (const { row } of group) {
    const cmp = mergeRank(row) - mergeRank(survivor);
    if (cmp > 0 || (cmp === 0 && row.id < survivor.id)) survivor = row;
  }
  const strong = identityKeys({
    phone: survivor.phone,
    email: survivor.email,
    name: survivor.name,
    source: survivor.source,
  }).find((k) => k.startsWith('phone:') || k.startsWith('email:') || k.startsWith('namesrc:'));
  return strong ?? `id:${survivor.id}`;
}

/** Union two suppression lists, keeping the earliest createdAt per key. */
function mergeSuppressed(
  a: SuppressedIdentityRow[],
  b: SuppressedIdentityRow[],
): SuppressedIdentityRow[] {
  const byKey = new Map<string, SuppressedIdentityRow>();
  for (const row of [...a, ...b]) {
    const existing = byKey.get(row.key);
    if (!existing) byKey.set(row.key, { ...row });
    else existing.createdAt = Math.min(existing.createdAt, row.createdAt);
  }
  return [...byKey.values()];
}

/**
 * Union touchpoints by id, re-pointing each to its person's survivor id so a merged-away duplicate's
 * history follows the survivor. `idRemap` maps every source person id → the survivor id it merged into.
 *
 * A demote tombstone (`demotedAt`) is STICKY and resolved to the EARLIEST stamp on either side. That
 * has to be symmetric, because both devices run this merge independently and only converge if they
 * compute the same row — and `min` is. Sticky-rather-than-live is what stops the churn that made this
 * worth fixing: the old code DELETED these rows, the union then resurrected them from the peer, and
 * the next launch deleted them again, so the desktop's touchpoint count oscillated by ~645 every sync
 * and the summary reported them all as "new". Nothing is lost by keeping the tombstone — the row is
 * still there, and `restoreDemotedContactAnchors` lifts it.
 */
function mergeTouchpoints(
  a: TouchpointRow[],
  b: TouchpointRow[],
  idRemap: Map<string, string>,
): TouchpointRow[] {
  const byId = new Map<string, TouchpointRow>();
  for (const tp of [...a, ...b]) {
    const personId = idRemap.get(tp.personId) ?? tp.personId;
    const existing = byId.get(tp.id);
    if (!existing) byId.set(tp.id, { ...tp, personId, demotedAt: tp.demotedAt ?? null });
    // On an id collision keep the earlier-seen row but ensure the survivor person id + tombstone.
    else {
      existing.personId = personId;
      existing.demotedAt = minNullable(existing.demotedAt, tp.demotedAt ?? null);
    }
  }
  return [...byId.values()];
}

/** Earliest of two nullable stamps, treating null as "absent" rather than as a value. */
function minNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.min(a, b);
}

/**
 * Union contact points across both devices, deduped by (survivor person, kind,
 * normalized key). Each point is re-pointed to its person's survivor id (via
 * `idRemap`) so a merged-away duplicate's numbers follow the survivor, exactly
 * like touchpoints. On a (person, kind, key) collision the winner is
 * DETERMINISTIC — a primary beats a non-primary, then the lexicographically
 * smaller id — so both devices compute the identical set and converge, and a
 * re-sync is idempotent. A peer predating the table contributes an empty list,
 * so the union simply preserves this device's points (never a crash).
 */
function mergeContactPoints(
  local: ContactPointRow[] | undefined,
  remote: ContactPointRow[] | undefined,
  idRemap: Map<string, string>,
): ContactPointRow[] {
  const byKey = new Map<string, ContactPointRow>();
  for (const cp of [...(local ?? []), ...(remote ?? [])]) {
    const personId = idRemap.get(cp.personId) ?? cp.personId;
    const row: ContactPointRow = { ...cp, personId };
    const key = `${personId}\u0000${row.kind}\u0000${row.normalizedKey}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
      continue;
    }
    // Deterministic winner: primary beats extra, then the smaller id.
    const better =
      row.isPrimary !== existing.isPrimary
        ? row.isPrimary > existing.isPrimary
        : row.id < existing.id;
    if (better) byKey.set(key, row);
  }
  return [...byKey.values()];
}

/**
 * Union family/relationship rows across both devices, deduped by (survivor person,
 * normalized name, relationship). Each row is re-pointed to its person's survivor id
 * (via `idRemap`) so a merged-away duplicate's family follows the survivor, exactly
 * like {@link mergeContactPoints}. A peer predating the table contributes an empty
 * list, so the union simply preserves this device's relationships (never a crash).
 *
 * CONTENT-AWARE collision winner (see {@link winningRelationship}). The previous
 * tie-break — "the lexicographically smaller id" — was DEAD CODE: `relationshipId`
 * is derived from exactly the (person, normalizedName, relationship) triple this map
 * is keyed on, so two devices holding the same logical row hold the IDENTICAL id,
 * `row.id < existing.id` is always false, and since local is iterated first LOCAL
 * SILENTLY ALWAYS WON. An edit made on the peer — a birthday typed onto an Assistant
 * family row (`birthday*`) or a newly linked person (`relatedPersonId`) — could never
 * propagate here. We now resolve by which row carries MORE information, which is the
 * signal that actually moves on those edits, and only fall back to the id once the
 * content is indistinguishable (the pre-dedupe case where the two rows still carry
 * different person-scoped ids). Winner selection is a total order over the pair's own
 * content, so it is order-independent (both devices converge) and idempotent.
 */
function mergeRelationships(
  local: RelationshipRow[] | undefined,
  remote: RelationshipRow[] | undefined,
  idRemap: Map<string, string>,
): RelationshipRow[] {
  const byKey = new Map<string, RelationshipRow>();
  for (const rel of [...(local ?? []), ...(remote ?? [])]) {
    const personId = idRemap.get(rel.personId) ?? rel.personId;
    // A LINKED row points at another person; re-point that link through the same survivor map so a
    // linked family member merged away during dedupe stays linked to their survivor row.
    const relatedPersonId =
      rel.relatedPersonId != null ? idRemap.get(rel.relatedPersonId) ?? rel.relatedPersonId : rel.relatedPersonId;
    const row: RelationshipRow = { ...rel, personId, relatedPersonId };
    const key = `${personId}\u0000${row.normalizedName}\u0000${row.relationship}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
      continue;
    }
    byKey.set(key, winningRelationship(existing, row));
  }
  return [...byKey.values()];
}

/**
 * The surviving relationship on a (person, normalizedName, relationship) collision.
 * Compared in strict priority order, every step a pure function of the two rows so the
 * result is the same whichever side is `existing` and whichever device runs it:
 *   1. the RICHER row ({@link relationshipInfoRank}) — the edit signal;
 *   2. the LATER `createdAt` — a weak recency hint (the write path never bumps it on an
 *      edit, so it only separates rows genuinely re-created at different times);
 *   3. the lexicographically smaller {@link relationshipSignature}, which ends in the id
 *      and is therefore a TOTAL order: without it two same-rank rows differing only in an
 *      un-ranked column (e.g. `source`) would each keep their own local copy and the two
 *      devices would never converge.
 */
function winningRelationship(existing: RelationshipRow, row: RelationshipRow): RelationshipRow {
  const rankExisting = relationshipInfoRank(existing);
  const rankRow = relationshipInfoRank(row);
  if (rankRow !== rankExisting) return rankRow > rankExisting ? row : existing;
  if (row.createdAt !== existing.createdAt) return row.createdAt > existing.createdAt ? row : existing;
  return relationshipSignature(row) < relationshipSignature(existing) ? row : existing;
}

/**
 * How much a relationship row carries, as disjoint weights so the fields rank in strict
 * priority rather than by a raw count (a link must never be outvoted by two birthday
 * parts). `relatedPersonId` is highest because it is STRUCTURAL — a linked row is half of
 * a forward/reverse pair on another person's card, and a linked row's birthday lives on
 * the linked PERSON (`setRelationshipBirthday`), so dropping the link loses strictly more
 * than dropping a birthday. A display `name` that survived normalization (proper casing)
 * ranks last: real information, but the cheapest to lose.
 */
function relationshipInfoRank(row: RelationshipRow): number {
  let rank = 0;
  if (row.relatedPersonId != null) rank += 8;
  if (row.birthdayMonth != null && row.birthdayDay != null) rank += 4;
  if (row.birthdayYear != null) rank += 2;
  if (row.name.trim() && row.name.trim() !== row.normalizedName) rank += 1;
  return rank;
}

/** Canonical, order-independent rendering of a row's content — the last-resort total order. */
function relationshipSignature(row: RelationshipRow): string {
  return [
    row.relatedPersonId ?? '',
    row.birthdayMonth ?? '',
    row.birthdayDay ?? '',
    row.birthdayYear ?? '',
    row.name,
    row.source,
    row.id,
  ].join('\u0000');
}

/**
 * Union free-form person tags across both devices, deduped by (survivor person,
 * normalized key). Each tag is re-pointed to its person's survivor id (via `idRemap`)
 * so a merged-away duplicate's tags follow the survivor, exactly like
 * {@link mergeContactPoints} / {@link mergeRelationships}. A peer predating the table
 * contributes an empty list, so the union simply preserves this device's tags.
 *
 * SOURCE-AWARE collision winner: the SAME (person, normalizedKey) home-location
 * tag can carry a DIFFERENT `source` on each device — e.g. one device flipped a
 * `meeting-guess` "Vancouver" to a `linkedin` scan while the other still has the
 * guess (identical deterministic id, so the plain id tie-break can't tell them
 * apart). We resolve by AUTHORITY (see {@link locationSourceRank}): the
 * higher-authority source wins (manual > linkedin > meeting-guess), so a scan
 * beats a guess and both devices converge on the same source. Ranks tie (the
 * normal case for skills/interests, source null) → the lexicographically smaller
 * id wins, preserving the prior deterministic, idempotent behavior.
 *
 * LADDER CLEANUP: after the union, a friend who ended up with an AUTHORITATIVE
 * home drops the lower city signals it supersedes — an address (survivor
 * `mailingAddress`) or a manual/LinkedIn city tag clears a `meeting-guess`, and
 * an address clears a `linkedin` scan — so the merged state matches what the
 * on-device write guards would have produced (a resurrected guess from a peer
 * that synced before the address landed can't linger next to a real home).
 */
function mergePersonTags(
  local: PersonTagRow[] | undefined,
  remote: PersonTagRow[] | undefined,
  idRemap: Map<string, string>,
  mergedPeople: readonly PersonRow[],
): PersonTagRow[] {
  const byKey = new Map<string, PersonTagRow>();
  for (const pt of [...(local ?? []), ...(remote ?? [])]) {
    const personId = idRemap.get(pt.personId) ?? pt.personId;
    const row: PersonTagRow = { ...pt, personId };
    const key = `${personId}\u0000${row.normalizedKey}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
      continue;
    }
    byKey.set(key, winningLocationTag(existing, row));
  }
  return dropSupersededLocationTags([...byKey.values()], mergedPeople);
}

/**
 * The surviving tag on a (person, normalizedKey) collision: the HIGHER-authority
 * source wins (see {@link locationSourceRank}); on an authority tie, the
 * lexicographically smaller id wins so both devices converge deterministically.
 * Non-location tags carry a null source (equal top rank), so they keep the exact
 * prior smaller-id behavior.
 */
function winningLocationTag(existing: PersonTagRow, row: PersonTagRow): PersonTagRow {
  const rankExisting = locationSourceRank(existing.source);
  const rankRow = locationSourceRank(row.source);
  if (rankRow !== rankExisting) return rankRow > rankExisting ? row : existing;
  return row.id < existing.id ? row : existing;
}

/**
 * Enforce the home-location authority ladder across the merged tag set: a friend
 * with an authoritative home drops the lower city signals it supersedes, so the
 * merge output equals the on-device write-guard result. An address (survivor
 * `mailingAddress`) or a manual/LinkedIn city tag clears a `meeting-guess`; an
 * address clears a `linkedin` scan. All other tags pass through untouched.
 */
function dropSupersededLocationTags(
  tags: PersonTagRow[],
  mergedPeople: readonly PersonRow[],
): PersonTagRow[] {
  const addressed = new Set<string>();
  for (const p of mergedPeople) {
    if ((p.mailingAddress ?? '').trim()) addressed.add(p.id);
  }
  const authoritativeCity = new Set<string>();
  for (const t of tags) {
    if (t.source === LOCATION_SOURCE.manualGroup || t.source === LOCATION_SOURCE.linkedin) {
      authoritativeCity.add(t.personId);
    }
  }
  return tags.filter((t) => {
    if (t.source === LOCATION_SOURCE.meetingGuess) {
      return !addressed.has(t.personId) && !authoritativeCity.has(t.personId);
    }
    if (t.source === LOCATION_SOURCE.linkedin) {
      return !addressed.has(t.personId);
    }
    return true;
  });
}

/** Union rows keyed by a string column, preferring the LOCAL side on a key collision. */
function unionByKey<T>(local: T[], remote: T[], keyOf: (t: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const row of remote) byKey.set(keyOf(row), row);
  for (const row of local) byKey.set(keyOf(row), row); // local wins on conflict
  return [...byKey.values()];
}

/**
 * Settings-key prefixes for the shared-circle STATUS triad. A local circle shared
 * into a pooled circle is recorded across up to three `settings` rows per circle
 * key `k`:
 *   - `shared_circle_for:<k>`      = the shared-circle id. PRESENCE = "shared".
 *     UNCHANGED semantics + value, so every existing badge/roster reader keeps
 *     working off presence-of-mapping.
 *   - `shared_circle_for_at:<k>`   = epoch-ms of the most recent SHARE (companion;
 *     absent = a legacy/undated share, treated as "oldest" by the merge).
 *   - `shared_circle_for_tomb:<k>` = epoch-ms of the most recent UN-SHARE
 *     (TOMBSTONE). Grow-only, so an un-share propagates and can be compared.
 * See `sharedCircleMapKey` / `sharedCircleShareAtKey` / `sharedCircleUnshareTombKey`.
 */
const SHARED_CIRCLE_MAP_PREFIX = 'shared_circle_for:';
const SHARED_CIRCLE_AT_PREFIX = 'shared_circle_for_at:';
const SHARED_CIRCLE_TOMB_PREFIX = 'shared_circle_for_tomb:';

/**
 * A definitively-personal side asserts "not shared" at epoch 0 — NEWER than an
 * UNDATED legacy share (−∞) but OLDER than any real dated share (> 0). This encodes
 * "pre-timestamp actions predate post-timestamp actions", which is exactly what
 * makes the current VCs case converge to PERSONAL: the desktop hard-removed VCs
 * before tombstones existed (so it holds a live personal circle with no mapping and
 * no tomb), while the phone still holds an undated legacy share. 0 beats −∞ → the
 * un-share wins. A GENUINE recent share on the peer carries a real `_at` (> 0), so
 * it still beats this weak assertion and is never wrongly un-shared.
 */
const IMPLICIT_UNSHARE_AT = 0;

/** Classify a settings key as part of the shared-circle triad, extracting its circle key. */
function classifySharedCircleSetting(
  key: string,
): { kind: 'map' | 'at' | 'tomb'; circleKey: string } | null {
  if (key.startsWith(SHARED_CIRCLE_TOMB_PREFIX)) {
    return { kind: 'tomb', circleKey: key.slice(SHARED_CIRCLE_TOMB_PREFIX.length) };
  }
  if (key.startsWith(SHARED_CIRCLE_AT_PREFIX)) {
    return { kind: 'at', circleKey: key.slice(SHARED_CIRCLE_AT_PREFIX.length) };
  }
  if (key.startsWith(SHARED_CIRCLE_MAP_PREFIX)) {
    return { kind: 'map', circleKey: key.slice(SHARED_CIRCLE_MAP_PREFIX.length) };
  }
  return null;
}

/** Parse a settings value as a finite epoch-ms integer, or undefined when absent/non-numeric. */
function parseEpoch(raw: string | undefined): number | undefined {
  if (raw == null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** One device's shared/personal assertion for a single circle key. */
type SharedCircleSide = {
  /** the shared-circle id when a mapping is present, else undefined ("not shared here") */
  mapId: string | undefined;
  /** epoch-ms of the share when dated (a legacy/undated share leaves this undefined) */
  shareAt: number | undefined;
  /** epoch-ms of a real un-share tombstone, when present */
  tombAt: number | undefined;
  /** live personal circle in the registry with NO mapping and NO tomb → implicit un-share */
  personal: boolean;
};

/** Read a side's shared/personal assertion for `circleKey` from its settings + circle registry. */
function readSharedCircleSide(
  settings: Map<string, string>,
  circles: CircleRow[],
  circleKey: string,
): SharedCircleSide {
  const mapId = settings.get(SHARED_CIRCLE_MAP_PREFIX + circleKey);
  const shareAt = parseEpoch(settings.get(SHARED_CIRCLE_AT_PREFIX + circleKey));
  const tombAt = parseEpoch(settings.get(SHARED_CIRCLE_TOMB_PREFIX + circleKey));
  const liveCircle = circles.some((c) => c.key === circleKey && c.deletedAt == null);
  return {
    mapId: mapId ?? undefined,
    shareAt,
    tombAt,
    personal: liveCircle && mapId == null && tombAt == null,
  };
}

/**
 * Resolve the shared/personal status of ONE circle key by newest-timestamp-wins,
 * emitting the canonical settings rows for the winner. SYMMETRIC in its two sides
 * (all inputs folded via max / min-id / sets), so both device orderings compute the
 * identical rows and converge. A REAL tombstone is carried forward grow-only so it
 * keeps propagating and stays comparable on later syncs.
 */
function resolveOneSharedCircleSetting(
  circleKey: string,
  local: SharedCircleSide,
  remote: SharedCircleSide,
): SettingRow[] {
  // Best SHARE assertion: greatest dated ts (undated/legacy = −∞); deterministic
  // smallest-id tie-break so both orderings pick the same winner.
  let bestShareId: string | undefined;
  let bestShareTs = -Infinity;
  let bestShareDated = false;
  for (const side of [local, remote]) {
    if (side.mapId == null) continue;
    const ts = side.shareAt ?? -Infinity;
    if (ts > bestShareTs || (ts === bestShareTs && (bestShareId == null || side.mapId < bestShareId))) {
      bestShareTs = ts;
      bestShareId = side.mapId;
      bestShareDated = side.shareAt != null;
    }
  }
  const hasShare = bestShareId != null;

  // Best UN-SHARE assertion: real tombstones ∪ an implicit personal assertion (epoch 0).
  const realTombs: number[] = [];
  if (local.tombAt != null) realTombs.push(local.tombAt);
  if (remote.tombAt != null) realTombs.push(remote.tombAt);
  const realTombMax = realTombs.length ? Math.max(...realTombs) : undefined;
  const unshareTimes = [...realTombs];
  if (local.personal) unshareTimes.push(IMPLICIT_UNSHARE_AT);
  if (remote.personal) unshareTimes.push(IMPLICIT_UNSHARE_AT);
  const hasUnshare = unshareTimes.length > 0;
  const bestUnshareTs = hasUnshare ? Math.max(...unshareTimes) : -Infinity;

  const rows: SettingRow[] = [];
  // SHARED wins when there is a share and no un-share out-dates it (ties → keep shared).
  const shared = hasShare && (!hasUnshare || bestShareTs >= bestUnshareTs);
  if (shared) {
    rows.push({ key: SHARED_CIRCLE_MAP_PREFIX + circleKey, value: bestShareId as string });
    if (bestShareDated) rows.push({ key: SHARED_CIRCLE_AT_PREFIX + circleKey, value: String(bestShareTs) });
  }
  // Carry a REAL tombstone forward grow-only (whether or not it won) so it keeps
  // propagating; NEVER materialize a fabricated tomb from the implicit epoch-0 assertion.
  if (realTombMax != null) {
    rows.push({ key: SHARED_CIRCLE_TOMB_PREFIX + circleKey, value: String(realTombMax) });
  }
  return rows;
}

/**
 * Merge the two devices' `settings`. Every key OUTSIDE the shared-circle triad keeps
 * the pre-existing generic {@link unionByKey} behavior (local-wins on a clash) —
 * unchanged. The `shared_circle_for*` triad is resolved by last-write-wins so the
 * shared↔personal status of a circle converges across devices: a newer un-share
 * tombstone drops the mapping (and the "shared" badge) on the peer; a newer re-share
 * restores it; a definitively-personal side beats an undated legacy share (the VCs
 * case). Deterministic/symmetric for the triad, so both orderings converge.
 */
function mergeSettings(
  local: SettingRow[],
  remote: SettingRow[],
  localCircles: CircleRow[],
  remoteCircles: CircleRow[],
): SettingRow[] {
  const others = unionByKey(
    local.filter((s) => classifySharedCircleSetting(s.key) == null),
    remote.filter((s) => classifySharedCircleSetting(s.key) == null),
    (s) => s.key,
  );

  const localMap = new Map(local.map((s) => [s.key, s.value]));
  const remoteMap = new Map(remote.map((s) => [s.key, s.value]));
  const circleKeys = new Set<string>();
  for (const s of [...local, ...remote]) {
    const classified = classifySharedCircleSetting(s.key);
    if (classified) circleKeys.add(classified.circleKey);
  }

  const sharedRows: SettingRow[] = [];
  for (const circleKey of circleKeys) {
    const localSide = readSharedCircleSide(localMap, localCircles, circleKey);
    const remoteSide = readSharedCircleSide(remoteMap, remoteCircles, circleKey);
    sharedRows.push(...resolveOneSharedCircleSetting(circleKey, localSide, remoteSide));
  }

  return [...others, ...sharedRows];
}

/**
 * The last-EDIT time of a circle row: its `updatedAt`, or `createdAt` when it has
 * never been edited (a legacy/seeded row). A soft-delete stamps `updatedAt` too,
 * so a deleted row's edit time equals its delete time.
 */
function circleEditTime(row: CircleRow): number {
  return row.updatedAt ?? row.createdAt;
}

/**
 * Stable, side-independent comparison of a circle's MUTABLE fields, used only to
 * break a tie when two sides carry the SAME `updatedAt` but different values. It
 * must be symmetric (comparing a→b yields the negation of b→a) so both devices
 * pick the identical survivor regardless of which side is "local".
 */
function compareCircleFields(a: CircleRow, b: CircleRow): number {
  const key = (r: CircleRow): string =>
    [r.label, r.shortLabel, r.color ?? '', r.tint ?? '', r.cadenceDays, r.softLimit ?? -1, r.position].join('\u0000');
  const ka = key(a);
  const kb = key(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** The side whose MUTABLE circle fields win: greater `updatedAt` (null = oldest), stable tie-break. */
function circleFieldWinner(a: CircleRow, b: CircleRow): CircleRow {
  const au = a.updatedAt ?? -Infinity;
  const bu = b.updatedAt ?? -Infinity;
  if (au !== bu) return au > bu ? a : b;
  return compareCircleFields(a, b) <= 0 ? a : b;
}

function maxNullableCircle(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * Resolve ONE circle key from the (optional) local + remote rows to a single
 * survivor, deciding tombstone-vs-alive by comparing the newest delete time to
 * the newest edit time. A newer EDIT revives a deletion; a newer (or tied)
 * DELETE kills it (deletion is safer than a zombie). Symmetric in its two args.
 *
 * `reviveAfter` is the strongest manual-move stamp (`circleUpdatedAt`) among the
 * SURVIVING people who point at this circle key (see {@link resolveCircleRegistry}).
 * A manual/locked move stamped AFTER the tombstone is a deliberate, newer user
 * action that a stale peer tombstone must not silently undo — so it REVIVES the
 * circle even when the registry's own `updatedAt` never caught up (e.g. a desktop
 * shared→personal prune that forgot to bump `circles.updated_at`). Because the
 * stamp is folded from the merged (symmetric) people set, both devices compute the
 * identical value, so the revive is deterministic/convergent. A genuinely deleted
 * circle with no surviving newer referent (reviveAfter absent or ≤ the delete)
 * stays tombstoned exactly as before.
 */
function resolveOneCircle(
  l: CircleRow | undefined,
  r: CircleRow | undefined,
  reviveAfter?: number,
): CircleRow {
  const present = [l, r].filter((x): x is CircleRow => x != null);
  const base = present.reduce((acc, row) => circleFieldWinner(acc, row));

  const newestEdit = Math.max(...present.map(circleEditTime));
  const deleteTimes = present.map((c) => c.deletedAt).filter((x): x is number => x != null);
  const newestDelete = deleteTimes.length ? Math.max(...deleteTimes) : null;
  // A locked/stamped move newer than the tombstone revives the circle — a deliberate
  // user action must never be orphaned by a stale peer tombstone.
  const revivedByMove = newestDelete != null && reviveAfter != null && reviveAfter > newestDelete;
  // Tombstoned iff a delete is at least as new as the newest edit (ties → deleted),
  // UNLESS a newer manual move revives it.
  const tombstoned = newestDelete != null && newestDelete >= newestEdit && !revivedByMove;

  return {
    ...base,
    // Stable identity + provenance, independent of which side won the fields.
    key: base.key,
    isBuiltin: (l?.isBuiltin ?? 0) || (r?.isBuiltin ?? 0) ? 1 : 0,
    isTerminal: (l?.isTerminal ?? 0) || (r?.isTerminal ?? 0) ? 1 : 0,
    createdAt: Math.min(...present.map((c) => c.createdAt)),
    // When a move revives the circle, carry that move's stamp as the live edit time
    // so the revived state beats the stale tombstone on the NEXT sync too (durable,
    // still symmetric because `reviveAfter` is folded from the merged people set).
    updatedAt: revivedByMove
      ? maxNullableCircle(maxNullableCircle(l?.updatedAt ?? null, r?.updatedAt ?? null), reviveAfter)
      : maxNullableCircle(l?.updatedAt ?? null, r?.updatedAt ?? null),
    deletedAt: tombstoned ? newestDelete : null,
  };
}

/**
 * Deterministically re-sequence the LIVE (non-tombstoned) circles so positions
 * stay dense (0..n-1) and unique, with the intake ("new") circle pinned first and
 * the terminal ("Network") group pinned last — mirroring `sortCircles` in
 * `@/lib/circles`. Symmetric: same input set → identical positions on both
 * devices. Tombstoned rows keep whatever position the field-merge chose (they're
 * hidden), sorted after the live ones by key so the array order is deterministic.
 */
function resequenceCircleRows(rows: CircleRow[]): CircleRow[] {
  const rank = (r: CircleRow): number => (r.key === INTAKE_CIRCLE_KEY ? -1 : r.isTerminal ? 1 : 0);
  const alive = rows
    .filter((r) => r.deletedAt == null)
    .sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (a.position !== b.position) return a.position - b.position;
      return a.key.localeCompare(b.key);
    })
    .map((r, i) => ({ ...r, position: i }));
  const dead = rows.filter((r) => r.deletedAt != null).sort((a, b) => a.key.localeCompare(b.key));
  return [...alive, ...dead];
}

/**
 * Merge the two devices' circle REGISTRIES (the `circles` table itself) with a
 * deterministic, last-write-wins policy — replacing the old "local wins" union so
 * a rename / recolor / reorder / cadence change / DELETE actually propagates
 * cross-device.
 *
 * For every key present on either side we pick a survivor via {@link resolveOneCircle}:
 *   - Compute each side's edit time (`updatedAt ?? createdAt`) and delete time
 *     (`deletedAt`). The row is TOMBSTONED iff the newest deletedAt is ≥ the
 *     newest editTime across both sides (a newer edit REVIVES it; ties → deleted).
 *   - The survivor's mutable fields (label/shortLabel/color/tint/cadence/softLimit/
 *     position) come from the side with the greater `updatedAt` (null = oldest);
 *     `key`, `isBuiltin`, `isTerminal` are stable and the earliest `createdAt` wins.
 * Live survivors are then re-sequenced to dense positions. The result is
 * SYMMETRIC/DETERMINISTIC — `resolveCircleRegistry(a, b)` and `(b, a)` yield
 * byte-identical rows (including `updatedAt`/`deletedAt`) — so both devices
 * converge without depending on which side is "local".
 *
 * `circleUpdatedAtByKey` carries, per circle key, the strongest manual-move stamp
 * (`circleUpdatedAt`) among the SURVIVING people who point at that key. A move
 * stamped after a tombstone REVIVES the circle (see {@link resolveOneCircle}) so a
 * locked/newer personal-circle move can never be orphaned by a stale peer
 * tombstone whose `updatedAt` never caught up. Omit it (legacy callers/tests) and
 * the tombstone logic behaves exactly as before.
 */
export function resolveCircleRegistry(
  local: CircleRow[],
  remote: CircleRow[],
  circleUpdatedAtByKey?: ReadonlyMap<string, number>,
): CircleRow[] {
  const localByKey = new Map(local.map((c) => [c.key, c]));
  const remoteByKey = new Map(remote.map((c) => [c.key, c]));
  const keys = new Set<string>([...localByKey.keys(), ...remoteByKey.keys()]);
  const survivors: CircleRow[] = [];
  for (const key of keys) {
    survivors.push(
      resolveOneCircle(localByKey.get(key), remoteByKey.get(key), circleUpdatedAtByKey?.get(key)),
    );
  }
  return resequenceCircleRows(survivors);
}

/**
 * Settings-key prefix for the id-keyed shared-circle DELETE / UN-SHARE tombstone
 * (`shared_circle_deleted:<sharedCircleId>`, see `sharedCircleDeletedTombKey`).
 * Inlined here (not imported from the data layer) to keep this pure module free of
 * a cycle back through the repository — the same discipline `sync-devices.ts` and
 * `shared-circles.ts` use for the `shared_circle_for*` prefixes. PRESENCE of the
 * key (its value is the epoch-ms delete time) authoritatively blocks a circle from
 * (re)materializing, so the auto-join union below drops any circle/member whose id
 * carries a tombstone in the MERGED settings.
 */
const SHARED_CIRCLE_DELETED_PREFIX = 'shared_circle_deleted:';

/** The set of shared-circle ids carrying a delete/un-share tombstone in the merged settings. */
function deletedSharedCircleIds(mergedSettings: readonly SettingRow[]): Set<string> {
  const ids = new Set<string>();
  for (const s of mergedSettings) {
    if (s.key.startsWith(SHARED_CIRCLE_DELETED_PREFIX)) {
      ids.add(s.key.slice(SHARED_CIRCLE_DELETED_PREFIX.length));
    }
  }
  return ids;
}

/**
 * The set of shared-circle ids that are STILL ACTIVELY SHARED after the merge — i.e. some
 * NON-DELETED local circle currently maps to them. `mergeSettings` only emits a
 * `shared_circle_for:<circleKey>` row when the share out-ranks any un-share (share wins), so its
 * mere presence in the merged settings means circle `<circleKey>` is currently shared; we then
 * confirm the target circle itself is live (present in the merged registry, not soft-deleted).
 *
 * This is the authority a stale `shared_circle_deleted:<id>` tombstone must yield to: a circle a
 * paired device is actively sharing RIGHT NOW is not a ghost, so auto-join must adopt it (see
 * {@link mergeDatabases}). Ghosts with no live mapping (a real un-share) carry no row here and stay
 * blocked by their tombstone.
 */
function liveSharedCircleMappingTargetIds(
  mergedSettings: readonly SettingRow[],
  mergedCircles: readonly CircleRow[],
): Set<string> {
  const liveCircleKeys = new Set(
    mergedCircles.filter((c) => c.deletedAt == null).map((c) => c.key),
  );
  const ids = new Set<string>();
  for (const s of mergedSettings) {
    if (!s.key.startsWith(SHARED_CIRCLE_MAP_PREFIX)) continue;
    const circleKey = s.key.slice(SHARED_CIRCLE_MAP_PREFIX.length);
    if (s.value && liveCircleKeys.has(circleKey)) ids.add(s.value);
  }
  return ids;
}

/**
 * UNION the two devices' shared-circle REGISTRY rows (`shared_circles`) so a circle
 * the user joined/created on ONE of their paired devices AUTO-JOINS the other — the
 * registry row carries the per-circle content KEY (`circleKey`), the roster rides
 * {@link mergeSharedCircleMembers}, and both travel the SAME trusted device-sync
 * snapshot the whole DB already does. Same-user, device-to-device only: phone +
 * desktop share one participant identity (persisted in `settings`), so adopting the
 * peer's owner/member row — key and role included — is coherent.
 *
 * Rules:
 *   - DROP any circle whose id carries a delete/un-share tombstone in the merged
 *     settings (`deletedIds`) so a deleted circle can NEVER auto-resurrect — this is
 *     what keeps auto-join and the `shared_circle_deleted:<id>` tombstone from
 *     fighting (mirrors `createSharedCircle`'s tomb refusal + `listSharedCircles`'
 *     filter).
 *   - LOCAL-WINS on an id collision (both devices already hold the circle): keep THIS
 *     device's row verbatim — same circle, same key, and its per-device relay
 *     `opCursor` must not be regressed. Matches the local-wins registry preservation
 *     the full-DB replace already uses.
 *   - ADOPT a remote-only circle (the auto-join case), but RESET `opCursor` to 0 so the
 *     freshly-joined device re-pulls the whole op log from the relay and materializes
 *     every pooled contribution (exactly what `joinSharedCircle` does), rather than
 *     trusting the peer's cursor and skipping ops it never saw.
 *
 * NOT symmetric by design, and it needn't be: `local` is always the device applying the
 * union (`mergeDatabases(local, remote)`), each device runs its own merge, and `opCursor`
 * is inherently per-device local state — so both devices still converge on the same SET of
 * circles (union minus tombstones), each just keeping its own cursor. Registry rows are
 * UPSERT-only downstream (never deleted by a peer that lacks the row), preserving copy-not-move.
 */
export function mergeSharedCircles(
  local: SharedCircleRow[] | undefined,
  remote: SharedCircleRow[] | undefined,
  deletedIds: ReadonlySet<string>,
): SharedCircleRow[] {
  const byId = new Map<string, SharedCircleRow>();
  for (const c of local ?? []) {
    if (deletedIds.has(c.id)) continue;
    byId.set(c.id, c);
  }
  for (const c of remote ?? []) {
    if (deletedIds.has(c.id) || byId.has(c.id)) continue;
    // Remote-only → newly adopted: re-pull the full op log by resetting the cursor.
    byId.set(c.id, { ...c, opCursor: 0 });
  }
  return [...byId.values()];
}

/**
 * UNION the two devices' shared-circle MEMBER rows (`shared_circle_members`) so an
 * auto-joined circle (see {@link mergeSharedCircles}) also carries the roster the board
 * resolves pooled contributions THROUGH (a contribution's `contributorId` is matched to a
 * member's public key to verify + attribute its ops). Keyed by the row id
 * (`<sharedCircleId>:<participantId>`); LOCAL-WINS on a collision (idempotent re-sync).
 * Members of a TOMBSTONED circle are dropped so a deleted circle leaves no dangling roster.
 * UPSERT-only downstream, so a member the peer lacks is never deleted (copy-not-move).
 */
export function mergeSharedCircleMembers(
  local: SharedCircleMemberRow[] | undefined,
  remote: SharedCircleMemberRow[] | undefined,
  deletedIds: ReadonlySet<string>,
): SharedCircleMemberRow[] {
  const byId = new Map<string, SharedCircleMemberRow>();
  for (const m of remote ?? []) {
    if (deletedIds.has(m.sharedCircleId)) continue;
    byId.set(m.id, m);
  }
  for (const m of local ?? []) {
    if (deletedIds.has(m.sharedCircleId)) continue;
    byId.set(m.id, m); // local wins on collision
  }
  return [...byId.values()];
}

/**
 * Compute the non-destructive UNION of `local` and `remote`.
 *
 * Pass `resolution` (from the conflict UI) on the SECOND call to apply the user's circle choices;
 * omit it on the first call to discover the conflicts. The function is deterministic, so calling it
 * with the same inputs + resolution on both devices yields the identical merged snapshot — which is
 * what makes the two devices converge.
 */
export function mergeDatabases(
  local: DbSnapshot,
  remote: DbSnapshot,
  resolution?: CircleResolution,
): MergeResult {
  const all: SidedPerson[] = [
    ...local.people.map((row) => ({ side: 'local' as const, row })),
    ...remote.people.map((row) => ({ side: 'remote' as const, row })),
  ];
  const groups = groupByIdentity(all);

  const mergedPeople: PersonRow[] = [];
  const idRemap = new Map<string, string>();
  const conflicts: CircleConflict[] = [];
  let notesConcatenated = 0;
  let peopleDeduped = 0;
  let peopleAdded = 0;
  let peopleImported = 0;
  let circleDifferences = 0;
  let circlesKeptLocal = 0;
  let circlesFromRemote = 0;

  for (const group of groups) {
    const hasLocal = group.some((g) => g.side === 'local');
    const hasRemote = group.some((g) => g.side === 'remote');
    const bothSides = hasLocal && hasRemote;
    if (bothSides) peopleDeduped += 1;
    else peopleAdded += 1;
    // "Imported" = the person came ONLY from the remote device, i.e. genuinely new to this device.
    // Local-only people (also counted in peopleAdded) are NOT imports.
    if (hasRemote && !hasLocal) peopleImported += 1;

    const survivor = mergeGroupFields(group, () => {
      notesConcatenated += 1;
    });
    const { circle, circleLocked, circleUpdatedAt, conflict } = resolveCircle(group, survivor.name, resolution);
    survivor.circle = circle;
    survivor.circleLocked = circleLocked;
    // Carry the WINNING side's manual-move stamp so the row round-trips through the snapshot and a
    // future merge keeps resolving by last-write-wins (and re-syncs stay idempotent/convergent).
    survivor.circleUpdatedAt = circleUpdatedAt;

    if (conflict) {
      // Tally what happened to this disagreement for the always-on summary (the final circle equals one
      // of the two sides' circles, since they differ).
      circleDifferences += 1;
      if (survivor.circle === conflict.localCircle) circlesKeptLocal += 1;
      else circlesFromRemote += 1;
      // A conflict is "answered" (resolved, not surfaced) when the user pinned it individually OR chose
      // a global "use this device for all" ({@link CIRCLE_RESOLUTION_ALL}). Otherwise surface it — every
      // disagreement is shown, including one-side-locked ones that used to be hidden.
      const answered =
        !!resolution && (!!resolution[conflict.key] || !!resolution[CIRCLE_RESOLUTION_ALL]);
      if (!answered) conflicts.push(conflict);
    }

    for (const { row } of group) idRemap.set(row.id, survivor.id);
    mergedPeople.push(survivor);
  }

  // Apply the unioned suppression list: someone whose identity keys hit a suppressed key is hidden on
  // BOTH devices after sync (deleted on either ⇒ hidden on both) — UNLESS they were deliberately
  // restored more recently than the tombstone that would hide them.
  //
  // That exception is required, not a nicety. `mergeSuppressed` is a pure union and nothing ever
  // deletes suppression rows, so the list is grow-only ACROSS DEVICES: the keys a restore removes here
  // are handed straight back by any peer that still holds them. Without comparing times, a restore
  // could therefore never survive a sync no matter how thoroughly it cleared its own tombstones.
  // Comparing instead of deleting also means the peer needs no new behaviour — a stale key is simply
  // outranked, so it can keep existing harmlessly.
  const mergedSuppressed = mergeSuppressed(local.suppressed, remote.suppressed);
  const suppressedAt = new Map(mergedSuppressed.map((r) => [r.key, r.createdAt]));
  if (suppressedAt.size > 0) {
    for (const p of mergedPeople) {
      if (p.hidden === 1) continue;
      // The NEWEST tombstone claiming this identity is the one to beat: if the most recent deletion
      // still predates the restore, none of the older ones can outrank it either.
      let newestHit: number | null = null;
      for (const key of identityKeys({
        phone: p.phone,
        email: p.email,
        name: p.name,
        source: p.source,
      })) {
        const at = suppressedAt.get(key);
        if (at != null) newestHit = newestHit == null ? at : Math.max(newestHit, at);
      }
      if (newestHit == null) continue;
      // No restore on record ⇒ hide, exactly as before this rule existed. Every person hidden before
      // `restored_at` shipped, and everyone an older peer describes, lands here.
      if (p.restoredAt != null && p.restoredAt > newestHit) continue;
      p.hidden = 1;
      // Record WHEN the deletion that won happened, so a re-merge of this row reaches the same answer
      // through `resolveHiddenState` instead of depending on the tombstone sweep running again.
      p.hiddenAt = maxNullable(p.hiddenAt ?? null, newestHit);
    }
  }

  // Per circle key, the strongest manual-move stamp among the SURVIVING (visible)
  // people who point at it. Feeds the registry merge so a locked/newer personal-circle
  // move REVIVES its target circle rather than letting a stale peer tombstone win (and
  // then stranding the person on Network). Hidden people don't keep a circle alive.
  const circleUpdatedAtByKey = new Map<string, number>();
  for (const p of mergedPeople) {
    if (p.hidden === 1 || p.circleUpdatedAt == null) continue;
    const current = circleUpdatedAtByKey.get(p.circle);
    if (current == null || p.circleUpdatedAt > current) {
      circleUpdatedAtByKey.set(p.circle, p.circleUpdatedAt);
    }
  }

  // Resolve settings + the circle registry first so the shared-circle union can read the merged
  // `shared_circle_deleted:<id>` tombstones AND the merged live mappings — a delete/un-share on
  // EITHER device blocks a circle from auto-materializing (auto-join vs. tombstone).
  const mergedSettings = mergeSettings(local.settings, remote.settings, local.circles, remote.circles);
  const mergedCircles = resolveCircleRegistry(local.circles, remote.circles, circleUpdatedAtByKey);

  // A stale `shared_circle_deleted:<id>` tombstone must NOT block a circle a paired device is
  // STILL actively sharing (a live local circle maps to it). Such a circle is not a ghost, so it
  // REVIVES: auto-join adopts it and — because the id-keyed delete tomb is grow-only and can't be
  // cleared cross-device by a hard delete — we DROP the stale tomb from the merged settings so both
  // devices converge on "shared". Without this, a transient tomb (e.g. from a startup heal on older
  // local state) would permanently veto auto-join and also make `listSharedCircles` hide the circle
  // even after its registry row was persisted. A genuine ghost (un-shared, no live mapping) carries
  // no live-mapping row, keeps its tombstone, and stays blocked.
  const deletedIds = deletedSharedCircleIds(mergedSettings);
  const liveMappedIds = liveSharedCircleMappingTargetIds(mergedSettings, mergedCircles);
  const revivedIds = new Set([...deletedIds].filter((id) => liveMappedIds.has(id)));
  const effectiveDeletedIds = new Set([...deletedIds].filter((id) => !revivedIds.has(id)));
  const convergedSettings = revivedIds.size
    ? mergedSettings.filter(
        (s) =>
          !(
            s.key.startsWith(SHARED_CIRCLE_DELETED_PREFIX) &&
            revivedIds.has(s.key.slice(SHARED_CIRCLE_DELETED_PREFIX.length))
          ),
      )
    : mergedSettings;

  const merged: DbSnapshot = {
    people: mergedPeople,
    suppressed: mergedSuppressed,
    touchpoints: mergeTouchpoints(local.touchpoints, remote.touchpoints, idRemap),
    circles: mergedCircles,
    settings: convergedSettings,
    contactPoints: mergeContactPoints(local.contactPoints, remote.contactPoints, idRemap),
    relationships: mergeRelationships(local.relationships, remote.relationships, idRemap),
    personTags: mergePersonTags(local.personTags, remote.personTags, idRemap, mergedPeople),
    // Same-user AUTO-JOIN: union the relay-only registry + roster (key included) so a
    // shared circle held on one paired device lands on the other. Tombstone-aware (a REVIVED,
    // still-shared circle overrides its stale tomb) + local-wins; contributions are NOT carried
    // (relay op-log re-pull rematerializes them).
    sharedCircles: mergeSharedCircles(local.sharedCircles, remote.sharedCircles, effectiveDeletedIds),
    sharedCircleMembers: mergeSharedCircleMembers(
      local.sharedCircleMembers,
      remote.sharedCircleMembers,
      effectiveDeletedIds,
    ),
  };

  return {
    merged,
    conflicts,
    stats: {
      peopleLocal: local.people.length,
      peopleRemote: remote.people.length,
      peopleMerged: mergedPeople.length,
      peopleAdded,
      peopleImported,
      peopleDeduped,
      suppressedMerged: mergedSuppressed.length,
      touchpointsMerged: merged.touchpoints.length,
      notesConcatenated,
      circleDifferences,
      circlesKeptLocal,
      circlesFromRemote,
    },
  };
}
