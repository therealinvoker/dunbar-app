/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import PersonOverlay from './[id]';

// The overlay REUSES the real `/person/[id]` friend-detail screen (imported, not
// forked). Stub it here to an observable marker so this suite can focus on the
// overlay's OWN contract — rendering the reused screen + the transparent-page
// effect — without dragging in the whole person-detail data/mocks surface.
jest.mock('@/app/person/[id]', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- hoisted jest.mock factory can't use ESM imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- hoisted jest.mock factory can't use ESM imports
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: () => React.createElement(Text, null, 'PersonDetailReused'),
  };
});

// The overlay observes React Navigation's `beforeRemove` (via expo-router's `useNavigation`) to signal
// the desktop shell that a dismiss has started. Stub `useNavigation` so the suite can capture the
// registered listener and invoke it. `mock`-prefixed names are allowed inside the hoisted factory.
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

const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
  tree.root.findAll((n) => n.children.some((c) => typeof c === 'string' && c.includes(needle)))
    .length > 0;

const render = (): TestRenderer.ReactTestRenderer => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PersonOverlay />);
  });
  return tree;
};

describe('PersonOverlay', () => {
  it('should render the reused /person/[id] friend-detail screen', () => {
    const tree = render();

    const reused = hasText(tree, 'PersonDetailReused');

    expect(reused).toBe(true);
  });
});

describe('PersonOverlay transparent page background (web)', () => {
  const originalOS = Platform.OS;
  let rootEl: HTMLElement;
  let innerEl: HTMLElement;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    // Seed a known opaque page so restoration can be asserted precisely.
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
    const tree = render();

    const htmlBg = document.documentElement.style.backgroundColor;
    const bodyBg = document.body.style.backgroundColor;
    const rootBg = rootEl.style.backgroundColor;
    const innerBg = innerEl.style.backgroundColor;

    expect(htmlBg).toBe('transparent');
    expect(bodyBg).toBe('transparent');
    expect(rootBg).toBe('transparent');
    expect(innerBg).toBe('transparent');

    act(() => tree.unmount());
  });

  it('should restore the original page background on unmount', () => {
    const tree = render();

    act(() => tree.unmount());

    const htmlBg = document.documentElement.style.backgroundColor;
    const bodyBg = document.body.style.backgroundColor;
    const rootBg = rootEl.style.backgroundColor;

    expect(htmlBg).toBe('rgb(10, 20, 30)');
    expect(bodyBg).toBe('rgb(40, 50, 60)');
    expect(rootBg).toBe('rgb(70, 80, 90)');
  });
});

describe('PersonOverlay desktop readiness signal (web)', () => {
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

  // The flag MUST be set on React commit (in a useEffect), not gated behind
  // requestAnimationFrame: the desktop shell keeps the webview occluded until it
  // lifts, and Chromium pauses rAF for a hidden guest — a rAF-gated flag would
  // never fire while occluded and the drawer would never appear.
  it('should publish the readiness flag on mount (commit, no paint required)', () => {
    const tree = render();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(true);

    act(() => tree.unmount());
  });

  it('should clear the readiness flag on unmount', () => {
    const tree = render();

    act(() => tree.unmount());

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(false);
  });

  it('should never publish the flag off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    const tree = render();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBeUndefined();

    act(() => tree.unmount());
  });
});

describe('PersonOverlay desktop dismiss signal (web)', () => {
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
    const tree = render();

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBe(false);

    act(() => tree.unmount());
  });

  it('should register a beforeRemove listener while mounted', () => {
    const tree = render();

    const registered = mockAddListener.mock.calls.some(([event]) => event === 'beforeRemove');

    expect(registered).toBe(true);

    act(() => tree.unmount());
  });

  it('should flag dismissing when the screen begins to remove', () => {
    const tree = render();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBe(true);

    act(() => tree.unmount());
  });

  it('should clear the readiness flag when the screen begins to remove', () => {
    const tree = render();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(false);

    act(() => tree.unmount());
  });

  it('should fire the immediate host dismiss nudge on beforeRemove', () => {
    const tree = render();

    act(() => {
      mockNavListeners.beforeRemove?.();
    });

    const nudges = notifyHost.mock.calls.map(([message]) => message);

    expect(nudges).toContain('overlay-dismissing');

    act(() => tree.unmount());
  });

  it('should never touch the dismissing flag off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    const tree = render();

    const dismissing = g.__dunbarOverlayDismissing;

    expect(dismissing).toBeUndefined();

    act(() => tree.unmount());
  });
});

describe('PersonOverlay transparent page background (native no-op)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    document.body.style.backgroundColor = 'rgb(1, 2, 3)';
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    document.body.style.backgroundColor = '';
  });

  it('should leave the page background untouched off web', () => {
    const tree = render();

    const bodyBg = document.body.style.backgroundColor;

    expect(bodyBg).toBe('rgb(1, 2, 3)');

    act(() => tree.unmount());
  });
});
