import TodayStream from '@/components/Today/TodayStream/TodayStream';

/**
 * The Today tab now renders the vertical "unified inbox" stream. The previous
 * horizontal card deck lives on, verbatim and importable, as
 * `@/components/Today/ClassicToday` — this branch is the rollback, so flipping
 * back during dogfooding is a one-line swap here (no runtime toggle).
 */
export default function Today() {
  return <TodayStream />;
}
