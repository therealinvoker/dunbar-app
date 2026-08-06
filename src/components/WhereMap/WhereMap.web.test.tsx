/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { type ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { type PlaceMarker } from '@/lib/place-markers';

// The CSS side-effect import in WhereMap.web has no meaning under jest — stub it.
jest.mock('maplibre-gl/dist/maplibre-gl.css', () => ({}), { virtual: true });

// Theme is read through hooks; drive it from this mutable flag so we can flip
// light ↔ dark between renders and assert the style the map is asked to load.
let mockIsDark = false;
jest.mock('@/hooks/use-theme', () => {
  const { BrightColors, BrightDarkColors } = require('@/constants/theme');
  return {
    useColors: () => (mockIsDark ? BrightDarkColors : BrightColors),
    useIsDark: () => mockIsDark,
  };
});

// Record every style the MapLibre map is constructed with / switched to, without
// booting a real WebGL map (impossible in jest). The factory may only close over
// `mock`-prefixed names, so the recorders live here and are reset per test.
const mockMapCtorStyles: string[] = [];
const mockSetStyleCalls: string[] = [];
jest.mock('maplibre-gl', () => {
  class MockMap {
    constructor(opts: { style: string }) {
      mockMapCtorStyles.push(opts.style);
    }
    addControl(): this {
      return this;
    }
    getCanvas(): { style: Record<string, unknown> } {
      return { style: {} };
    }
    on(): void {}
    once(): void {}
    getBounds(): {
      getWest: () => number;
      getSouth: () => number;
      getEast: () => number;
      getNorth: () => number;
    } {
      return { getWest: () => 0, getSouth: () => 0, getEast: () => 0, getNorth: () => 0 };
    }
    getCenter(): { lat: number; lng: number } {
      return { lat: 0, lng: 0 };
    }
    getZoom(): number {
      return 11;
    }
    setStyle(url: string): void {
      mockSetStyleCalls.push(url);
    }
    easeTo(): void {}
    remove(): void {}
  }
  class MockMarker {
    setLngLat(): this {
      return this;
    }
    addTo(): this {
      return this;
    }
    remove(): void {}
  }
  return {
    Map: MockMap,
    Marker: MockMarker,
    NavigationControl: class {},
    AttributionControl: class {},
    setWorkerUrl: () => {},
  };
  // maplibre-gl is an ESM/browser-only package the native jest resolver can't
  // load; a virtual mock lets us stand it in without resolving the real module.
}, { virtual: true });

const STYLE_LIGHT = 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json';
const STYLE_DARK = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

const MARKERS: readonly PlaceMarker[] = [{ location: 'Portland, OR', lat: 45.52, lng: -122.68 }];

// The map host is a raw <div>; react-test-renderer hands host refs `null` unless
// we supply a node mock. The init effect early-returns on a null container, so
// give it a minimal element stand-in (only `.style.setProperty` is touched).
function createNodeMock(el: ReactElement): unknown {
  if ((el.props as { className?: string }).className === 'dunbar-where-map') {
    return document.createElement('div');
  }
  return null;
}

// Require lazily so the mocks above are in place before the module loads.
function loadWhereMap(): typeof import('./WhereMap.web').WhereMap {
  return (require('./WhereMap.web') as typeof import('./WhereMap.web')).WhereMap;
}

function renderMap(): TestRenderer.ReactTestRenderer {
  const WhereMap = loadWhereMap();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <WhereMap markers={MARKERS} onMarkerClick={jest.fn()} followZoom={15} />,
      { createNodeMock },
    );
  });
  return tree;
}

describe('WhereMap.web basemap style selection', () => {
  beforeEach(() => {
    mockIsDark = false;
    mockMapCtorStyles.length = 0;
    mockSetStyleCalls.length = 0;
  });

  it('should initialize with the softer Voyager style in light mode', () => {
    mockIsDark = false;

    renderMap();

    expect(mockMapCtorStyles).toEqual([STYLE_LIGHT]);
    expect(STYLE_LIGHT).toContain('voyager');
  });

  it('should initialize with the dark-matter style in dark mode', () => {
    mockIsDark = true;

    renderMap();

    expect(mockMapCtorStyles).toEqual([STYLE_DARK]);
  });

  it('should swap to dark-matter via setStyle when the theme flips to dark', () => {
    mockIsDark = false;
    const WhereMap = loadWhereMap();
    const tree = renderMap();

    // No redundant setStyle on first mount (init already loaded the light style).
    expect(mockSetStyleCalls).toEqual([]);

    mockIsDark = true;
    act(() => {
      tree.update(<WhereMap markers={MARKERS} onMarkerClick={jest.fn()} followZoom={15} />);
    });

    expect(mockSetStyleCalls).toEqual([STYLE_DARK]);
  });

  it('should swap back to the Voyager style via setStyle when the theme flips to light', () => {
    mockIsDark = true;
    const WhereMap = loadWhereMap();
    const tree = renderMap();

    mockIsDark = false;
    act(() => {
      tree.update(<WhereMap markers={MARKERS} onMarkerClick={jest.fn()} followZoom={15} />);
    });

    expect(mockSetStyleCalls).toEqual([STYLE_LIGHT]);
  });
});
