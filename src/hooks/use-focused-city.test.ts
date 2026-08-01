/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { EMPTY_REVERSE_GEOCODE, type ReverseGeocode } from '@/lib/reverse-geocode';

import { useFocusedCity } from './use-focused-city';

const mockReverseGeocodeLocality = jest.fn();
jest.mock('@/lib/reverse-geocode', () => {
  const actual = jest.requireActual('@/lib/reverse-geocode');
  return {
    ...actual,
    reverseGeocodeLocality: (...a: unknown[]) => mockReverseGeocodeLocality(...a),
  };
});

const VANCOUVER: ReverseGeocode = {
  city: 'Vancouver',
  region: 'Metro Vancouver Regional District',
  candidates: ['Vancouver', 'Metro Vancouver Regional District', 'British Columbia'],
};

type Coord = { lat: number; lng: number } | null | undefined;

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderFocusedCity(coord: Coord, enabled: boolean): Promise<{ current: ReverseGeocode }> {
  const handle = { current: EMPTY_REVERSE_GEOCODE as ReverseGeocode };
  function Probe() {
    handle.current = useFocusedCity(coord, enabled);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
  });
  return handle;
}

beforeEach(() => {
  mockReverseGeocodeLocality.mockReset().mockResolvedValue(VANCOUVER);
});

describe('useFocusedCity', () => {
  it('should resolve the structured place (municipality + region + candidates) for the coordinate', async () => {
    const handle = await renderFocusedCity({ lat: 49.2827, lng: -123.1207 }, true);
    const { city, region, candidates } = handle.current;

    expect(city).toBe('Vancouver');
    expect(region).toBe('Metro Vancouver Regional District');
    expect(candidates).toContain('Vancouver');
    expect(mockReverseGeocodeLocality).toHaveBeenCalledWith({ lat: 49.2827, lng: -123.1207 });
  });

  it('should stay EMPTY and not reverse-geocode when disabled', async () => {
    const handle = await renderFocusedCity({ lat: 49.2827, lng: -123.1207 }, false);

    expect(handle.current).toEqual(EMPTY_REVERSE_GEOCODE);
    expect(mockReverseGeocodeLocality).not.toHaveBeenCalled();
  });

  it('should stay EMPTY and not reverse-geocode when there is no coordinate', async () => {
    const handle = await renderFocusedCity(null, true);

    expect(handle.current).toEqual(EMPTY_REVERSE_GEOCODE);
    expect(mockReverseGeocodeLocality).not.toHaveBeenCalled();
  });

  it('should degrade to EMPTY when reverse geocoding resolves nothing', async () => {
    mockReverseGeocodeLocality.mockResolvedValue(EMPTY_REVERSE_GEOCODE);

    const handle = await renderFocusedCity({ lat: 0.5, lng: 0.5 }, true);

    expect(handle.current).toEqual(EMPTY_REVERSE_GEOCODE);
  });
});
