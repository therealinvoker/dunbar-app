/// <reference types="jest" />
import type { LatLngBounds } from './place-markers';
import {
  boundsSamplePoints,
  distinctMunicipalities,
  IN_THIS_AREA_LABEL,
  viewportCityLabel,
} from './viewport-cities';

describe('boundsSamplePoints', () => {
  it('should return a 3x3 grid over the viewport with the center emitted first', () => {
    const bounds: LatLngBounds = { west: -123.4, south: 49.1, east: -122.8, north: 49.4 };

    const points = boundsSamplePoints(bounds);

    // Center first (reuses the rail's cached center lookup), then the eight
    // remaining grid points: corners + edge midpoints so interior municipalities
    // between the corners are still sampled.
    expect(points).toEqual([
      { lat: 49.25, lng: -123.1 },
      { lat: 49.4, lng: -123.4 },
      { lat: 49.4, lng: -123.1 },
      { lat: 49.4, lng: -122.8 },
      { lat: 49.25, lng: -123.4 },
      { lat: 49.25, lng: -122.8 },
      { lat: 49.1, lng: -123.4 },
      { lat: 49.1, lng: -123.1 },
      { lat: 49.1, lng: -122.8 },
    ]);
  });

  it('should average the center longitude across the antimeridian seam', () => {
    const bounds: LatLngBounds = { west: 170, south: -10, east: -170, north: 10 };

    const [center] = boundsSamplePoints(bounds);

    expect(center).toEqual({ lat: 0, lng: 180 });
  });
});

describe('distinctMunicipalities', () => {
  it('should dedupe case-insensitively, drop blanks, and keep first-seen order', () => {
    const cities = distinctMunicipalities([
      'North Vancouver',
      '  vancouver ',
      'Vancouver',
      null,
      '   ',
      'Burnaby',
      'VANCOUVER',
    ]);

    expect(cities).toEqual(['North Vancouver', 'vancouver', 'Burnaby']);
  });

  it('should return an empty array when nothing resolves', () => {
    const cities = distinctMunicipalities([null, undefined, '  ']);

    expect(cities).toEqual([]);
  });
});

describe('viewportCityLabel', () => {
  it('should read "In this area" when more than one municipality is in view', () => {
    const label = viewportCityLabel({
      cities: ['Vancouver', 'Burnaby', 'North Vancouver'],
      fallback: 'North Vancouver',
    });

    expect(label).toBe(IN_THIS_AREA_LABEL);
  });

  it('should read the single municipality name when exactly one is in view', () => {
    const label = viewportCityLabel({ cities: ['Vancouver'], fallback: 'North Vancouver' });

    expect(label).toBe('Vancouver');
  });

  it('should fall back to the provided name when no municipality has resolved yet', () => {
    const label = viewportCityLabel({ cities: [], fallback: 'North Vancouver' });

    expect(label).toBe('North Vancouver');
  });

  it('should return undefined when nothing has resolved and no fallback is given', () => {
    const label = viewportCityLabel({ cities: [], fallback: undefined });

    expect(label).toBeUndefined();
  });
});
