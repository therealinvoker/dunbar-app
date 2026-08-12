/// <reference types="jest" />
import { InteractionManager } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { type PlaceMarker } from '@/lib/place-markers';

import { DeferredWhereMap } from './DeferredWhereMap';
import { type WhereMapProps } from './WhereMap';

// Stub the real (expo-maps-backed) map so this test exercises ONLY the deferral
// wrapper — it never touches the native module. A testID lets us assert whether
// the heavy map has actually mounted vs. the lightweight placeholder.
jest.mock('./WhereMap', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    WhereMap: (props: WhereMapProps) => {
      void props;
      return React.createElement(RN.View, { testID: 'real-where-map' });
    },
  };
});

const MARKERS: readonly PlaceMarker[] = [{ location: 'Portland, OR', lat: 45.52, lng: -122.68 }];

const baseProps: WhereMapProps = {
  markers: MARKERS,
  onMarkerClick: jest.fn(),
  followZoom: 15,
  style: { flex: 1 },
};

function render(props: Partial<WhereMapProps> = {}): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DeferredWhereMap {...baseProps} {...props} />);
  });
  return tree;
}

function realMapCount(tree: TestRenderer.ReactTestRenderer): number {
  return tree.root.findAllByProps({ testID: 'real-where-map' }).length;
}

describe('DeferredWhereMap', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should render a lightweight placeholder (not the heavy map) on the first synchronous mount', () => {
    // Capture the interaction task WITHOUT running it, mimicking a frame in which
    // interactions have not yet settled.
    jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation(() => ({ then: () => Promise.resolve(), done: () => {}, cancel: () => {} }) as never);

    const tree = render();

    // The expensive map has NOT mounted yet…
    expect(realMapCount(tree)).toBe(0);
    // …but the map area is still occupied (the placeholder carries the caller's
    // map-surface style), so there is no empty/broken flash while it defers.
    expect(tree.root.findAllByProps({ style: baseProps.style }).length).toBeGreaterThan(0);
  });

  it('should mount the real map once interactions settle', () => {
    const tasks: (() => void)[] = [];
    jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task) => {
      if (typeof task === 'function') tasks.push(task as () => void);
      return { then: () => Promise.resolve(), done: () => {}, cancel: () => {} } as never;
    });

    const tree = render();
    expect(realMapCount(tree)).toBe(0);

    // Settle interactions → the heavy map mounts a beat later.
    act(() => {
      tasks.forEach((t) => t());
    });

    expect(realMapCount(tree)).toBeGreaterThan(0);
  });

  it('should render nothing (no placeholder) when there are no markers', () => {
    const tree = render({ markers: [] });

    expect(realMapCount(tree)).toBe(0);
    expect(tree.toJSON()).toBeNull();
  });
});
