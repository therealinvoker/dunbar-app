import type { CircleKey, Palette } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { GroupColumn } from '@/hooks/use-group-circles';
import type { PooledContribution, SharedCircleRosterMap } from '@/hooks/use-shared-circle-rosters';
import type { CircleView } from '@/hooks/use-theme';
import type { CircleSort, CircleSortField } from '@/lib/circle-member-sort';

/**
 * Props for the desktop-web multi-column Circles board.
 *
 * Everything is computed by the shared `Circles` screen (bucketing, ordering,
 * the move-commit + open/message/delete handlers) and passed in, so the board is
 * a pure presentation + drag-and-drop surface. The board is WEB ONLY: on native
 * the sibling `CirclesBoard.tsx` stub renders nothing and the swipe pager stays.
 */
export type CirclesBoardProps = {
  /** Visible circle keys, left → right = closest → most distant (intake "New" first when populated). */
  order: readonly CircleKey[];
  /** People bucketed by circle key (already sorted the same way the native lists show them). */
  byCircle: Record<string, Person[]>;
  /**
   * FAMILY search strings per person id — the linked family-member names,
   * free-text family names, and relationship labels ("Sibling", "Parent", …)
   * from the `relationships` table — so the search overlay can surface a friend
   * by a family member's name or a relationship word. Loaded ONCE by the shared
   * `Circles` screen (memoized, reactive to DB changes), never per keystroke.
   * Optional: absent → family isn't folded into the match (name/phone/email/
   * note/address still are).
   */
  familyByPerson?: ReadonlyMap<string, readonly string[]>;
  /** Member count per circle key. */
  counts: Record<string, number>;
  /**
   * Days between reach-outs per circle key (0 = no rhythm) — the SAME stored
   * cadence the native header's tappable rhythm label reads (`useCadenceDays`).
   * Drives the per-column rhythm text on the board.
   */
  cadenceDays: Record<string, number>;
  /** Theme-resolved circle metadata (label / ring color / pale tint) per key. */
  circleColors: Record<string, CircleView>;
  /**
   * The real move-destination circle keys (excludes the intake "New" inbox), i.e.
   * the exact set the native swipe can land a card in. A person can be dropped
   * into any of these except their current circle.
   */
  moveTargets: readonly CircleKey[];
  /** The active base palette (surfaces, ink, borders, danger…). */
  colors: Palette;
  /** System dark mode — drives the light-only card lift. */
  isDark: boolean;
  /** Name formatter (respects the user's given/family name-order preference). */
  displayName: (name: string) => string;
  /**
   * The active within-circle member sort (A–Z, Last contacted, or Has photo).
   * The people in `byCircle` are ALREADY ordered by this (the shared `Circles`
   * screen sorts once for both surfaces); the board only needs it to render the
   * sort control and reflect the current field + direction.
   */
  sort: CircleSort;
  /**
   * Pick a sort field (from the dropdown): re-picking the active field flips its
   * direction, picking another switches to it. The screen recomputes + persists
   * the choice.
   */
  onSelectSortField: (field: CircleSortField) => void;
  /**
   * Commit a circle move — the SAME optimistic commit the native swipe fires
   * (`onMoveCommit`): writes via the repository and reloads. Called on a valid
   * cross-circle drop or a "Move to …" menu action. Returns the in-flight
   * repository-write promise so the board can render the move OPTIMISTICALLY and
   * roll it back only if that write actually rejects (native callers ignore it).
   */
  onMove: (
    id: string,
    from: CircleKey,
    name: string,
    target: CircleKey,
    fromIndex: number,
  ) => void | Promise<unknown>;
  /**
   * The person the user has designated as THEMSELVES — the single, pinned
   * occupant of the fixed "You" column that always leads (leftmost) the board,
   * ahead of every real circle. It is a synthetic/virtual column rendered
   * client-side only: it is NOT a persisted circle, is never part of `order` /
   * `moveTargets` / `byCircle`, and is never fed into circle merge/sync. Absent
   * or `null` → the column shows its "Set up your card" state instead. The self
   * person is also filtered OUT of the real circle columns so they only ever
   * appear once (in "You"). Tapping the card opens their detail via the SAME
   * `onOpen` every other profile card uses.
   */
  selfPerson?: Person | null;
  /**
   * Open the designate-your-card flow (the Profile screen) from the "You"
   * column's empty setup state. Optional — absent → the setup affordance is inert.
   */
  onOpenSelfSetup?: () => void;
  /** Open the person detail screen. */
  onOpen: (p: Person) => void;
  /** Open the single-recipient message composer for the person. */
  onMessage: (p: Person) => void;
  /** Remove the contact (with the shared undo flow). */
  onDelete: (p: Person) => void;
  /**
   * Open the circle-settings / reach-out rhythm picker for a circle — the SAME
   * destination the native header's tappable cadence label opens (`setRhythmKey`
   * → `RhythmPicker`, a Popover on web). Wired only to real (non-intake) circles.
   */
  onOpenRhythm: (key: CircleKey) => void;
  /**
   * Open the circle message composer ("Message all") for a circle — the SAME
   * `/message-circle` route the native header pushes (a SidePanel on web).
   */
  onMessageCircle: (key: CircleKey) => void;
  /**
   * Open the "Message all" broadcast composer for a SHARED circle — the SAME
   * `/message-circle` route, scoped by a `shared` param (the shared-circle id)
   * that resolves the POOLED roster (every member's contributions, yours AND
   * peers') as ad-hoc recipients, plus a `label` for the header. Distinct from
   * `onMessageCircle` (which messages the local circle's `people`): a shared
   * column messages the pool. Absent → the shared column falls back to the
   * personal "Message all" when it has local members.
   */
  onMessageShared?: (sharedCircleId: string, label: string) => void;
  /**
   * Open the SHARE-CIRCLE flow for a circle — creates or manages a shared,
   * pooled circle from this local circle (opens the `/share-circle` panel).
   * OPTIONAL + config-gated: the shared-circles feature is dormant until the
   * relay is configured, so the shared `Circles` screen passes this ONLY when
   * `isSharedCircleRelayConfigured()` is true. Absent → the header kebab hides
   * its "Share circle" item entirely, keeping the feature invisible.
   */
  onShare?: (key: CircleKey, label: string) => void;
  /**
   * Per-circle SHARED (pooled) status: for each local circle key that has been
   * shared, the shared-circle id plus the display names of the OTHER members
   * (excluding the local user). Drives the "Shared with …" indicator on the
   * column header. Absent key → the circle isn't shared (no indicator). The
   * shared `Circles` screen resolves this from the `shared_circle_for:<key>`
   * mapping + the shared-circle member roster.
   */
  sharedByCircle?: Record<string, { sharedCircleId: string; withNames: string[] }>;
  /**
   * The FULL pooled roster per shared-circle id (every member's live
   * contributions), so a shared circle's COLUMN renders its pooled contacts as
   * cards — not just the header's "Shared with …" text. Keyed by
   * `sharedCircleId` (the value in `sharedByCircle[key].sharedCircleId`). The
   * board de-dupes each column's roster against the personal-circle members
   * already shown there, so a local person contributed to a circle mapped to
   * their OWN column appears once, while one contributed to a DIFFERENT column
   * shows in both. Loaded by the shared `Circles` screen via
   * `useSharedCircleRosters` (db-guarded, version-reactive). Absent → no pooled
   * cards (feature dormant / no db).
   */
  sharedRosters?: SharedCircleRosterMap;
  /**
   * Withdraw the local user's own pooled contribution when its card is dragged
   * OUT of the shared column — the SAME `applyDragShareActions` withdraw path the
   * pooled-detail screen and the profile toggle use. Tombstones only that
   * circle's contribution; it never deletes the person or changes any personal
   * `circle`. Only ever called for the local user's own contributions (others'
   * pooled cards are not draggable). Absent → pooled cards are not withdrawable.
   */
  onWithdrawFromShared?: (sharedCircleId: string, localContribId: string) => void | Promise<unknown>;
  /**
   * Remove a PEER'S pooled contribution when its card is dragged OUT of the
   * shared column — the peer counterpart of {@link onWithdrawFromShared}, and the
   * same action the shared-contact detail screen's "Remove from this shared
   * circle" offers. Takes the WIRE contribution id
   * (`<contributorParticipantId>:<localContribId>`) because that is what an
   * EVICTION targets. Writes only this participant's own eviction row: the
   * contributor's contribution row, their copy of the person, and every local
   * `people` record are untouched. Absent → peer pooled cards can be dragged but
   * releasing them off-column does nothing.
   */
  onRemoveFromSharedPool?: (
    sharedCircleId: string,
    wireContributionId: string,
  ) => void | Promise<unknown>;
  /**
   * Open a shared circle's pooled-detail view (`/shared-circle/[id]`) — used by
   * the header's "Shared with …" indicator so a tap jumps to the pool. Optional;
   * absent → the indicator is a non-interactive badge.
   */
  onOpenSharedCircle?: (sharedCircleId: string) => void;
  /**
   * Open the CONTACT behind a pooled card (a tap on a pooled contact card, NOT
   * the "Shared with …" indicator). The shared `Circles` screen routes it: the
   * local user's OWN contribution (`mine`, whose `localContribId` is a local
   * person id) opens that person's normal `/person/[id]` profile; a PEER's
   * contribution opens a READ-ONLY `/shared-contact/[id]` view of just the shared
   * fields (name/phone/email/note/avatar — never conversations). Never routes to
   * `/shared-circle/[id]` (that "Circle not found" bug is why this exists).
   * Absent → pooled cards are not tappable.
   */
  onOpenSharedContact?: (contribution: PooledContribution) => void;
  /**
   * Open the add-contact flow — the SAME `/new-contact` route the native header
   * pushes (a Dialog on web). This is a GLOBAL action (the board's single "+
   * Friend" button beside the search box), so it takes no circle and lands the
   * new person in the default (Network) destination.
   */
  onNewContact: () => void;
  /**
   * Open the create-circle flow — the SAME `/new-circle` route the native
   * "manage circles" surface pushes (presented as a Dialog on web). A GLOBAL
   * board control (beside the search box / "+ Friend"); on success the new
   * circle column appears once the screen reloads its circles.
   */
  onNewCircle: () => void;
  /**
   * Go to the connect-sources / connections destination — the SAME
   * `/onboarding/connect-sources` (entry: 'settings') screen the Settings
   * "Connect sources" row opens. Used by the empty-board sample demo's success
   * state ("Add your contacts") to hand the user off into adding real contacts.
   */
  onAddContacts: () => void;
  /**
   * LOCAL group-circle columns (e.g. "Vancouver"), appended AFTER the closeness
   * columns. Each is a named, multi-membership grouping whose members ALSO keep
   * their closeness ring — created by the Where "Group all as <place>" action and
   * resolved by `useGroupCircles`. Deliberately SEPARATE from `byCircle` / `order`
   * / `moveTargets` / `counts` / `circleColors`, so the closeness drag/optimistic
   * machinery never treats a group column as a ring: a normal card can't be
   * dropped into a group (add is via the rail), and dragging a member OUT of a
   * group column removes them from the group ONLY (see `onRemoveFromGroup`).
   * Absent / empty → no group columns render.
   */
  groupColumns?: readonly GroupColumn[];
  /**
   * Remove a person from a group circle — fired when their card is dragged OUT of
   * the group column. Deletes only that membership; it NEVER changes the person's
   * closeness `circle`. Absent → group cards are not removable by drag.
   */
  onRemoveFromGroup?: (groupKey: CircleKey, personId: string) => void | Promise<unknown>;
  /**
   * Rename a group circle from its header kebab — updates only the group's DISPLAY
   * name (never its members or their closeness rings). Wired to the repository
   * `renameGroupCircle`. Absent → the group kebab hides its "Rename" item.
   */
  onRenameGroup?: (groupKey: CircleKey, name: string) => void | Promise<unknown>;
  /**
   * Delete a group circle from its header kebab — removes the group and ALL its
   * memberships (members keep their closeness ring). This is the ONLY way to
   * delete a Where-created group. Wired to the repository `deleteGroupCircle`.
   * Absent → the group kebab hides its "Delete" item.
   */
  onDeleteGroup?: (groupKey: CircleKey) => void | Promise<unknown>;
  /**
   * Open the "Message all" broadcast composer for a group circle — the SAME
   * `/message-circle` destination the closeness header uses, scoped to the group
   * (via a `group` param that resolves the group's members). Absent → the group
   * header hides its "Message all" action.
   */
  onMessageGroup?: (groupKey: CircleKey) => void;
};
