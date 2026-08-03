/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import PersonOverlay from './[id]';

// The overlay REUSES the real `/person/[id]` friend-detail screen (imported, not
// forked). Stub it here to an observable marker so this suite can focus on the
// overlay's OWN contract — rendering the reused screen + applying the shared
// desktop overlay presentation — without dragging in the whole person-detail
// data/mocks surface. The presentation signals themselves are covered by the
// co-located hook test (`useDesktopOverlayPresentation.test.ts`).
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

// `useDesktopOverlayPresentation` (used by the overlay) observes React Navigation's
// `beforeRemove` via `useNavigation`; stub it so rendering outside a navigator works.
jest.mock('expo-router', () => ({
  __esModule: true,
  useNavigation: () => ({ addListener: () => () => {} }),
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

    act(() => tree.unmount());
  });
});

describe('PersonOverlay desktop overlay presentation (web)', () => {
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

  it('should apply the shared overlay presentation (publishes the readiness flag on mount)', () => {
    const tree = render();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBe(true);

    act(() => tree.unmount());
  });

  it('should not apply the overlay presentation off web (native)', () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    const tree = render();

    const ready = g.__dunbarOverlayReady;

    expect(ready).toBeUndefined();

    act(() => tree.unmount());
  });
});
