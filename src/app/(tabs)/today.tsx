import { useCallback } from 'react';

import ClassicToday from '@/components/Today/ClassicToday';
import TodayStream from '@/components/Today/TodayStream/TodayStream';
import {
  parseTodayView,
  TODAY_VIEW_SETTING,
  type TodayView,
  TodayViewToggle,
} from '@/components/Today/TodayViewToggle';
import { setSetting } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';

/**
 * The Today tab — a thin wrapper that persists the user's Cards vs Stream choice
 * (`TODAY_VIEW_SETTING`, default Stream on a fresh install) and renders the
 * matching view, handing each one the segmented toggle to show in its own header.
 *
 * All of Today's behaviour lives in the two views: `ClassicToday` (the classic
 * horizontal card deck) and `TodayStream` (the vertical unified inbox). This file
 * only routes between them and owns the persisted preference, so the toggle is
 * available from either view and survives relaunches.
 */
export default function Today() {
  const view: TodayView = parseTodayView(useSetting(TODAY_VIEW_SETTING));

  const onChange = useCallback((next: TodayView) => {
    void setSetting(TODAY_VIEW_SETTING, next);
  }, []);

  const toggle = (
    <TodayViewToggle value={view} onChange={onChange} testID="today-view-toggle" />
  );

  return view === 'stream' ? (
    <TodayStream viewToggle={toggle} />
  ) : (
    <ClassicToday viewToggle={toggle} />
  );
}
