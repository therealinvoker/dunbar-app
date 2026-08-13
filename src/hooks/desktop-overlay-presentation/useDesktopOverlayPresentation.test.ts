/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { createElement } from 'react';
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { useDesktopOverlayPresentation } from './useDesktopOverlayPresentation';

// The dismiss handshake observes React Navigation's `beforeRemove` (via expo-router's `useNavigation`).
// Stub `useNavigation` so the suite can capture the registered listener and invoke it. `mock`-prefixed
// names are allowed inside the hoisted factory.
const mockNavListeners: Record<string, () => void> = {};
const mockAddListener = jest.fn((event: string, callback: () => void) => {
  mockNavListeners[event] = callback;
  return () => {
    delete mockNavListeners[event];
  };
});

jest.mock('expo-router', () => ({
  __esModule: true,
  useNavigation: () => ({ addListener: mockAddListener }),
}));

// Minimal harness that just runs the hook — this project renders with `react-test-renderer`
// (no `@testing-library/react`), so we drive mount/unmount through it.
function Harness() {
  useDesktopOverlayPresentation();
  return null;
}

const mount = (): TestRenderer.ReactTestRenderer => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(createElement(Harness));
  });
  return tree;
};

describe('useDesktopOverlayPresentation transparent page background (web)', () => {
  const originalOS = Platform.OS;
  let rootEl: HTMLElement;
  let innerEl: HTMLElement;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    document.documentElement.style.backgroundColor = 'rgb(10, 20, 30)';
    document.body.style.backgroundColor = 'rgb(40, 50, 60)';
    rootEl = document.createElement('div');
    rootEl.id = 'root';
    rootEl.style.backgroundColor = 'rgb(70, 80, 90)';
    innerEl = document.createElement('div');
    innerEl.style.backgroundColor = 'rgb(100, 110, 120)';
    rootEl.appendChild(innerEl);
    document.body.appendChild(rootEl);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    rootEl.remove();
    document.documentElement.style.backgroundColor = '';
    document.body.style.backgroundColor = '';
  });

  it('should force the page background transparent while mounted', () => {
    mount();

    const htmlBg = document.documentElement.style.backgroundColor;
    const bodyBg = document.body.style.backgroundColor;
    const rootBg = rootEl.style.backgroundColor;
    const innerBg = innerEl.style.backgroundColor;

    expect(htmlBg).toBe('transparent');
    expect(bodyBg).toBe('transparent');
    expect(rootBg).toBe('transparent');
    expect(innerBg).toBe('transparent');
  });

  it('should restore the original page background on unmount', () => {
    const tree = mount();

    act(() => tree.unmount());

    const htmlBg = document.documentElement.style.backgroundColor;
    const bodyBg = document.body.style.backgroundColor;
    const rootBg = rootEl.style.backgroundColor;

    expect(htmlBg).toBe('rgb(10, 20, 30)');
    expect(bodyBg).toBe('rgb(40, 50, 60)');
    expect(rootBg).toBe('rgb(70, 80, 90)');
  });
});

describe('useDesktopOverlayPresentation readiness signal (web)', () => {
  const originalOS = Platform.OS;
  const g = globalThis as { __dunbarOverlayReady?: boolean };

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    delete g.__dunbarOverlayReady;
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    delete g.__dunbarOverlayReady;
  });

  it('should publish the readiness flag on mount (commit, no paint required)', () => {
    mount();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(true);
  });

  it('should clear the readiness flag on unmount', () => {
    const tree = mount();

    act(() => tree.unmount());

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(false);
  });

  it('should never publish the flag off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    mount();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBeUndefined();
  });
});

describe('useDesktopOverlayPresentation dismiss signal (web)', () => {
  const originalOS = Platform.OS;
  const g = globalThis as {
    __dunbarOverlayDismissing?: boolean;
    __dunbarOverlayReady?: boolean;
    __dunbarNotifyHost?: (message: string) => void;
  };
  let notifyHost: jest.Mock;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    for (const key of Object.keys(mockNavListeners)) delete mockNavListeners[key];
    mockAddListener.mockClear();
    notifyHost = jest.fn();
    g.__dunbarNotifyHost = notifyHost;
    delete g.__dunbarOverlayDismissing;
    delete g.__dunbarOverlayReady;
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    delete g.__dunbarNotifyHost;
    delete g.__dunbarOverlayDismissing;
    delete g.__dunbarOverlayReady;
  });

  it('should reset the dismissing flag to false on mount so a fresh open is not seen as dismissing', () => {
    mount();

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBe(false);
  });

  it('should register a beforeRemove listener while mounted', () => {
    mount();

    const registered = mockAddListener.mock.calls.some(([event]) => event === 'beforeRemove');

    expect(registered).toBe(true);
  });

  it('should flag dismissing when the screen begins to remove', () => {
    mount();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBe(true);
  });

  it('should clear the readiness flag when the screen begins to remove', () => {
    mount();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(false);
  });

  it('should fire the immediate host dismiss nudge on beforeRemove', () => {
    mount();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const nudges = notifyHost.mock.calls.map(([message]) => message);

    expect(nudges).toContain('overlay-dismissing');
  });

  it('should never touch the dismissing flag off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    mount();

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBeUndefined();
  });
});

describe('useDesktopOverlayPresentation stacked-overlay depth signal (web)', () => {
  const originalOS = Platform.OS;
  const g = globalThis as {
    __dunbarOverlayDepth?: number;
    __dunbarOverlayDismissing?: boolean;
  };

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    for (const key of Object.keys(mockNavListeners)) delete mockNavListeners[key];
    mockAddListener.mockClear();
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    delete g.__dunbarOverlayDismissing;
  });

  // The depth counter is MODULE-scoped (it spans multiple overlay screens), so other tests in this file
  // can leave it non-zero. Assert RELATIVE to a baseline captured at the top of each test rather than an
  // absolute value.
  it('increments the published depth on mount and decrements it on unmount', () => {
    const base = g.__dunbarOverlayDepth ?? 0;

    const parent = mount();
    expect(g.__dunbarOverlayDepth).toBe(base + 1);

    const child = mount();
    expect(g.__dunbarOverlayDepth).toBe(base + 2);

    act(() => child.unmount());
    expect(g.__dunbarOverlayDepth).toBe(base + 1);

    act(() => parent.unmount());
    expect(g.__dunbarOverlayDepth).toBe(base);
  });

  it('clears the dismissing flag when a stacked child pops back to a parent overlay', () => {
    const parent = mount();
    const child = mount();
    const depthWithChild = g.__dunbarOverlayDepth ?? 0;

    // The child begins to dismiss (scrim tap / ✕ / router.back) → the shared dismiss signal flips true.
    act(() => {
      mockNavListeners.beforeRemove?.();
    });
    expect(g.__dunbarOverlayDismissing).toBe(true);

    // Child unmounts but the PARENT overlay is still mounted beneath → this was a pop, not a teardown:
    // the flag is cleared so the shell keeps the re-exposed parent drawer fronted.
    act(() => child.unmount());
    expect(g.__dunbarOverlayDismissing).toBe(false);
    expect(g.__dunbarOverlayDepth).toBe(depthWithChild - 1);

    act(() => parent.unmount());
  });

  it('never publishes the depth off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    const before = g.__dunbarOverlayDepth;

    mount();

    expect(g.__dunbarOverlayDepth).toBe(before);
  });
});
