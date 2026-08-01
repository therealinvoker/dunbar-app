/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import type { LatLngBounds } from '@/lib/place-markers';
import { EMPTY_REVERSE_GEOCODE, type ReverseGeocode } from '@/lib/reverse-geocode';

import { useViewportCities } from './use-viewport-cities';

const mockReverseGeocodeLocality = jest.fn();
jest.mock('@/lib/reverse-geocode', () => {
  const actual = jest.requireActual('@/lib/reverse-geocode');
  return {
    ...actual,
    reverseGeocodeLocality: (...a: unknown[]) => mockReverseGeocodeLocality(...a),
  };
});

function place(city: string | null): ReverseGeocode {
  return { city, region: null, candidates: city ? [city] : [] };
}

// A Metro-Vancouver-scale viewport spanning several municipalities.
const METRO_BOUNDS: LatLngBounds = { west: -123.3, south: 49.2, east: -122.9, north: 49.4 };

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderViewportCities(
  bounds: LatLngBounds | null | undefined,
  enabled: boolean,
): Promise<{ current: string[] }> {
  const handle = { current: [] as string[] };
  function Probe() {
    handle.current = useViewportCities(bounds, enabled);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return handle;
}

beforeEach(() => {
  mockReverseGeocodeLocality.mockReset().mockResolvedValue(place('Vancouver'));
});

describe('useViewportCities', () => {
  it('should collect the distinct municipalities across the viewport sample points', async () => {
    // Center → North Vancouver, corners → the surrounding municipalities.
    mockReverseGeocodeLocality
      .mockResolvedValueOnce(place('North Vancouver'))
      .mockResolvedValueOnce(place('Vancouver'))
      .mockResolvedValueOnce(place('West Vancouver'))
      .mockResolvedValueOnce(place('Vancouver'))
      .mockResolvedValueOnce(place('Burnaby'));

    const handle = await renderViewportCities(METRO_BOUNDS, true);
    const cities = handle.current;

    expect(cities).toEqual(['North Vancouver', 'Vancouver', 'West Vancouver', 'Burnaby']);
    expect(mockReverseGeocodeLocality).toHaveBeenCalledTimes(5);
  });

  it('should return a single municipality when every sample point resolves to it', async () => {
    mockReverseGeocodeLocality.mockResolvedValue(place('Vancouver'));

    const handle = await renderViewportCities(METRO_BOUNDS, true);
    const cities = handle.current;

    expect(cities).toEqual(['Vancouver']);
  });

  it('should stay empty and not reverse-geocode when disabled', async () => {
    const handle = await renderViewportCities(METRO_BOUNDS, false);
    const cities = handle.current;

    expect(cities).toEqual([]);
    expect(mockReverseGeocodeLocality).not.toHaveBeenCalled();
  });

  it('should stay empty and not reverse-geocode when there is no viewport', async () => {
    const handle = await renderViewportCities(null, true);
    const cities = handle.current;

    expect(cities).toEqual([]);
    expect(mockReverseGeocodeLocality).not.toHaveBeenCalled();
  });

  it('should drop sample points that resolve to no municipality', async () => {
    mockReverseGeocodeLocality
      .mockResolvedValueOnce(place('Vancouver'))
      .mockResolvedValueOnce(EMPTY_REVERSE_GEOCODE)
      .mockResolvedValueOnce(place('Burnaby'))
      .mockResolvedValueOnce(EMPTY_REVERSE_GEOCODE)
      .mockResolvedValueOnce(EMPTY_REVERSE_GEOCODE);

    const handle = await renderViewportCities(METRO_BOUNDS, true);
    const cities = handle.current;

    expect(cities).toEqual(['Vancouver', 'Burnaby']);
  });
});
