/**
 * Single source of truth for what Settings → "Replay tips" re-arms. Kept as
 * data (like `SETTINGS_TOUR_STEPS`) so adding a new first-run cue is one line
 * here and the reset handler can never forget it.
 */

import { CIRCLES_DRAG_DEMO_FLAG_KEY, CIRCLES_TOUR_FLAG_KEY } from '@/lib/circles-tour';
import { WHERE_SLIDER_HINT_FLAG_KEY } from '@/lib/where-slider-hint';

/** A persisted one-time flag and the value that re-arms it on replay. */
export type ReplayTipsReset = { key: string; value: string };

/**
 * The one-time "seen"/"completed" flags "Replay tips" clears so the matching
 * first-run hint or guided tour plays again. Value '0' re-arms each flag: the
 * gates (`shouldRunCirclesTour`, `shouldShowWhereSliderHint`) treat anything
 * other than the "seen" value ('1') as "show again". The launch-count window is
 * reset separately (`resetAppRunCount`) since it's a counter, not a flag.
 */
export const REPLAY_TIPS_FLAG_RESETS: readonly ReplayTipsReset[] = [
  { key: CIRCLES_TOUR_FLAG_KEY, value: '0' },
  // Re-arm the desktop-web drag coach-mark too, so "Replay tips" replays it on
  // desktop (it's gated to web at the Circles call site; harmless on native).
  { key: CIRCLES_DRAG_DEMO_FLAG_KEY, value: '0' },
  { key: WHERE_SLIDER_HINT_FLAG_KEY, value: '0' },
];
