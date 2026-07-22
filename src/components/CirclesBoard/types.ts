import type { CircleKey, Palette } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { CircleView } from '@/hooks/use-theme';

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
  /** Member count per circle key. */
  counts: Record<string, number>;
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
   * Commit a circle move — the SAME optimistic commit the native swipe fires
   * (`onMoveCommit`): writes via the repository and reloads. Called on a valid
   * cross-circle drop or a "Move to …" menu action.
   */
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void;
  /** Open the person detail screen. */
  onOpen: (p: Person) => void;
  /** Open the single-recipient message composer for the person. */
  onMessage: (p: Person) => void;
  /** Remove the contact (with the shared undo flow). */
  onDelete: (p: Person) => void;
};
