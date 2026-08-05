/**
 * PURE helpers shared by every surface that renders a SHARED circle's pooled
 * contributions (`shared_circle_contributions`, surfaced via
 * `useSharedCircleRosters`) ALONGSIDE its personal-ring members
 * (`people.circle`) — the desktop board (`CirclesBoard.web.tsx`) and the
 * native ring pager (`(tabs)/circles.tsx`). Centralizing the de-dupe rule and
 * the synthetic display-card shape here means a person who is BOTH a
 * personal-ring member and separately pooled can never drift out of sync
 * between the two surfaces, and a shared circle with ONLY pooled
 * contributions (no personal-ring member) renders identically everywhere.
 */
import type { CircleKey } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { PooledContribution } from '@/hooks/use-shared-circle-rosters';
import { initialsFromName } from '@/lib/format';

/**
 * PURE: a light contact match key for de-dupe — the lowercased name plus the
 * last 10 phone digits or the lowercased email. Formatting differences in the
 * phone (spaces, +1, dashes) collapse to the same key.
 */
function contactMatchKeys(name: string, phone: string | null, email: string | null): string[] {
  const n = name.trim().toLowerCase();
  const keys: string[] = [];
  if (phone) {
    const digits = phone.replace(/\D/g, '');
    if (digits) keys.push(`${n}|p:${digits.slice(-10)}`);
  }
  if (email) {
    const e = email.trim().toLowerCase();
    if (e) keys.push(`${n}|e:${e}`);
  }
  return keys;
}

/**
 * PURE: drop pooled contributions that are ALREADY shown as a personal-circle
 * card in the same column, so a person is never double-rendered. A pooled row
 * matches a member when its contributor local id equals the member's
 * `Person` id (the local user's own contributions carry that), or by name +
 * phone/email fallback (covers peers' contributions of someone you also keep
 * locally).
 */
export function dedupePooledContributions(
  roster: readonly PooledContribution[],
  members: readonly Person[],
): PooledContribution[] {
  if (roster.length === 0) return [];
  const memberIds = new Set(members.map((m) => m.id));
  const memberContact = new Set(
    members.flatMap((m) => contactMatchKeys(m.name, m.phone ?? null, m.email ?? null)),
  );
  return roster.filter((r) => {
    if (memberIds.has(r.localContribId)) return false;
    return !contactMatchKeys(r.name, r.phone, r.email).some((k) => memberContact.has(k));
  });
}

/**
 * Reserved id prefix marking a SYNTHETIC display card built from a pooled
 * contribution (see {@link buildPooledDisplayPerson}) rather than a real
 * `people` row — mirrors the `SELF_PROFILE_PERSON_ID` convention
 * (`self-profile-person.ts`) for distinguishing a non-database card so a
 * consumer (e.g. the ring pager's `onOpen` / swipe-move) can route or refuse
 * to treat it as a real person.
 */
const POOLED_CARD_ID_PREFIX = 'pooled-card:';

/** Build the synthetic display-card id for a pooled contribution's storage row id. */
export function pooledCardId(contributionId: string): string {
  return `${POOLED_CARD_ID_PREFIX}${contributionId}`;
}

/** Whether an id was minted by {@link pooledCardId} — i.e. a synthetic pooled display card, not a real person. */
export function isPooledCardId(id: string): boolean {
  return id.startsWith(POOLED_CARD_ID_PREFIX);
}

/**
 * Build a synthetic, READ-ONLY {@link Person} for a pooled contribution so it
 * can slot into an existing `Person[]` member list (the ring pager's flat +
 * sectioned FlatLists, `getPersonName`, `circleListKey`, …) without those call
 * sites needing a second, parallel data shape. Every rhythm/cadence/touchpoint
 * field is a neutral placeholder — a pooled card never renders (or should be
 * driven by) cadence, last-contact, or reps, and it must never be handed to a
 * personal-circle write (`setCircleQuiet` et al.): see {@link isPooledCardId}.
 */
export function buildPooledDisplayPerson(
  contribution: PooledContribution,
  circleKey: CircleKey,
): Person {
  const name = contribution.name.trim() || 'Contact';
  return {
    id: pooledCardId(contribution.id),
    name,
    initials: initialsFromName(name),
    circle: circleKey,
    cadence: 'Monthly',
    channelLabel: '',
    phone: contribution.phone ?? undefined,
    email: contribution.email ?? undefined,
    photoUri: contribution.photoThumb ?? undefined,
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
  };
}
