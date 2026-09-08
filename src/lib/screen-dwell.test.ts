/// <reference types="jest" />
import { createScreenDwellTracker, type ScreenDwellEmit } from './screen-dwell';

describe('screen-dwell tracker', () => {
  let emitted: { screen: string; seconds: number }[];
  let emit: ScreenDwellEmit;

  beforeEach(() => {
    emitted = [];
    emit = (screen, seconds) => emitted.push({ screen, seconds });
  });

  it('emits the previous screen’s elapsed seconds on the next enter', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.enter('/circles', 5_000); // 5s on Today
    expect(emitted).toEqual([{ screen: '/today', seconds: 5 }]);
  });

  it('rounds to the nearest second', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.enter('/circles', 5_400); // 5.4s → 5
    t.enter('/where', 5_400 + 5_600); // 5.6s → 6
    expect(emitted).toEqual([
      { screen: '/today', seconds: 5 },
      { screen: '/circles', seconds: 6 },
    ]);
  });

  it('drops sub-second (pass-through) dwells', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.enter('/circles', 400); // 0.4s
    expect(emitted).toEqual([]);
  });

  it('drops implausibly long dwells (a pause guard that failed)', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.enter('/circles', 2 * 60 * 60 * 1000); // 2h > 1h cap
    expect(emitted).toEqual([]);
  });

  it('does not count time while paused, and discards the paused gap', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.pause(3_000); // 3s counted so far
    t.resume(3_000 + 10_000); // 10s idle gap discarded
    t.flush(3_000 + 10_000 + 2_000); // +2s → 5s total
    expect(emitted).toEqual([{ screen: '/today', seconds: 5 }]);
  });

  it('treats overlapping pause reasons idempotently (no double subtract / resurrect)', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.pause(4_000); // idle
    t.pause(6_000); // backgrounded too — no-op, still paused at 4s
    t.resume(10_000); // one reason cleared
    t.resume(11_000); // already running — no-op
    t.flush(13_000); // 4s + (13-10)=3s = 7s
    expect(emitted).toEqual([{ screen: '/today', seconds: 7 }]);
  });

  it('starts the next screen already paused when a nav happens while paused', () => {
    const t = createScreenDwellTracker(emit);
    t.enter('/today', 0);
    t.pause(2_000); // 2s on Today, now paused (e.g. Assistant fronted)
    t.enter('/person/[id]', 5_000); // route changed underneath the occluded webview
    expect(emitted).toEqual([{ screen: '/today', seconds: 2 }]);
    // The new screen is NOT running until resumed.
    expect(t._state()).toMatchObject({ screen: '/person/[id]', running: false, paused: true });
    t.flush(10_000); // still paused → nothing accrued
    expect(emitted).toEqual([{ screen: '/today', seconds: 2 }]);
    // After resume it counts again.
    t.enter('/circles', 10_000);
    t.flush(12_000);
    expect(emitted).toEqual([{ screen: '/today', seconds: 2 }]);
    t.resume(12_000);
    // no active screen after flush → resume is a no-op
    expect(t._state()).toMatchObject({ screen: null });
  });

  it('flush with no active screen is a no-op', () => {
    const t = createScreenDwellTracker(emit);
    t.flush(1_000);
    expect(emitted).toEqual([]);
  });

  it('resume before any enter does nothing', () => {
    const t = createScreenDwellTracker(emit);
    t.resume(1_000);
    expect(t._state()).toMatchObject({ screen: null, running: false });
  });
});
