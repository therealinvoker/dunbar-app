/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { loadAppRunCountSync } from '@/hooks/use-onboarding-hints';

import { useFirstRunWiggle } from './use-first-run-wiggle';

// Capture the animation primitives so tests can assert the damped nudge fired
// (or didn't) without a worklets runtime. `mock`-prefixed names are allowed
// inside the hoisted jest.mock factory.
const mockWithDelay = jest.fn((_delay: number, anim: unknown) => anim);
const mockWithSequence = jest.fn((...steps: unknown[]) => steps[steps.length - 1]);
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedStyle: (factory: () => object) => factory(),
  withTiming: (toValue: number) => toValue,
  withDelay: (delay: number, anim: unknown) => mockWithDelay(delay, anim),
  withSequence: (...steps: unknown[]) => mockWithSequence(...steps),
}));

// A mutable stand-in for the persisted settings so the run-count store can be
// driven to "window open" (fresh) or "window closed" (past the limit).
const mockSettings: Record<string, string | undefined> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string): string | undefined => mockSettings[key],
  setSetting: jest.fn(),
}));

// Probe the style the hook returns, captured in an effect so the host stays pure.
let style: object | null = null;
const Host = () => {
  const s = useFirstRunWiggle();
  useEffect(() => {
    style = s;
  }, [s]);
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = async () => {
  await act(async () => {
    renderer = create(createElement(Host));
  });
};

describe('useFirstRunWiggle', () => {
  beforeEach(() => {
    style = null;
    mockWithDelay.mockClear();
    mockWithSequence.mockClear();
    for (const key of Object.keys(mockSettings)) delete mockSettings[key];
    // Fresh install → within the first-run window.
    loadAppRunCountSync();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    jest.restoreAllMocks();
  });

  it('should return a translateX transform style', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

    await mount();

    expect(style).toEqual({ transform: [{ translateX: 0 }] });
  });

  it('should play a one-shot damped nudge on first run when reduce motion is off', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);

    await mount();

    expect(mockWithSequence).toHaveBeenCalledTimes(1);
    expect(mockWithDelay).toHaveBeenCalledTimes(1);
  });

  it('should skip the nudge entirely when reduce motion is on', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

    await mount();

    expect(mockWithSequence).not.toHaveBeenCalled();
    expect(mockWithDelay).not.toHaveBeenCalled();
  });

  it('should not wiggle once the first-run window has closed', async () => {
    mockSettings.app_run_count = '11';
    loadAppRunCountSync();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);

    await mount();

    expect(mockWithSequence).not.toHaveBeenCalled();
  });
});
