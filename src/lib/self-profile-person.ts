import type { CircleKey } from '@/constants/theme';
import type { Person } from '@/data/types';

import { SELF_COLUMN_KEY } from './circle-column-groups';
import { initialsFromName } from './format';

/**
 * The reserved id of the SYNTHETIC "You" person built from the user's own
 * profile (display name + photo stored in Settings ▸ Profile) rather than from a
 * designated {@link Person} row. It reuses the "You" column's reserved key so a
 * consumer can distinguish this profile-backed self card from a real imported
 * person: tapping it opens the Profile editor, not `/person/[id]` (there is no
 * such row). Kept identical to {@link SELF_COLUMN_KEY} so both refer to the same
 * reserved "you" slot.
 */
export const SELF_PROFILE_PERSON_ID = SELF_COLUMN_KEY;

/** The subset of the user profile the synthetic self card needs. */
export type SelfProfileInput = {
  /** the user's display name (`user_display_name`) */
  displayName: string;
  /** the user's profile photo uri (`user_profile_image`), relative path / data uri */
  image?: string;
  phone?: string;
  email?: string;
};

/**
 * Build a synthetic {@link Person} representing the USER from their own profile
 * (the name/photo they configured in Settings ▸ Profile) so the "You" card can
 * show their real profile even when they have NOT designated a self-person row
 * on the board. Returns `null` only when there is nothing to show — no display
 * name AND no photo — in which case the caller falls back to the "Set up your
 * card" affordance.
 *
 * The returned person carries the reserved {@link SELF_PROFILE_PERSON_ID} so the
 * caller can route a tap to the Profile editor instead of `/person/[id]`. Every
 * rhythm/cadence field is a neutral placeholder — the "You" column never renders
 * cadence, last-contact, or reps for its single pinned card.
 */
export function buildSelfProfilePerson(input: SelfProfileInput): Person | null {
  const name = input.displayName.trim();
  const image = input.image?.trim() ?? '';
  if (!name && !image) return null;

  const resolvedName = name || 'You';
  return {
    id: SELF_PROFILE_PERSON_ID,
    name: resolvedName,
    initials: initialsFromName(resolvedName),
    circle: 'network' as CircleKey,
    cadence: 'Monthly',
    channelLabel: '',
    phone: input.phone?.trim() || undefined,
    email: input.email?.trim() || undefined,
    photoUri: image || undefined,
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
  };
}
