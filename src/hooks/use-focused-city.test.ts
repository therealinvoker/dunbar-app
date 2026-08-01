/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { useFocusedCity } from './use-focused-city';

const mockReverseGeocodeCity = jest.fn();
jest.mock('@/lib/reverse-geocode', () => ({
  reverseGeocodeCity: (...a: unknown[]) => mockReverseGeocodeCity(...a),
}));

type Coord = { lat: number; lng: number } | null | undefined;

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderFocusedCity(coord: Coord, enabled: boolean): Promise<{ current: string | null }> {
  const handle = { current: null as string | null };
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
  mockReverseGeocodeCity.mockReset().mockResolvedValue('Whistler');
});

describe('useFocusedCity', () => {
  it('should resolve the reverse-geocoded locality for the focused coordinate', async () => {
    const handle = await renderFocusedCity({ lat: 50.1163, lng: -122.9574 }, true);

    expect(handle.current).toBe('Whistler');
    expect(mockReverseGeocodeCity).toHaveBeenCalledWith({ lat: 50.1163, lng: -122.9574 });
  });

  it('should stay null and not reverse-geocode when disabled', async () => {
    const handle = await renderFocusedCity({ lat: 50.1163, lng: -122.9574 }, false);

    expect(handle.current).toBeNull();
    expect(mockReverseGeocodeCity).not.toHaveBeenCalled();
  });

  it('should stay null and not reverse-geocode when there is no coordinate', async () => {
    const handle = await renderFocusedCity(null, true);

    expect(handle.current).toBeNull();
    expect(mockReverseGeocodeCity).not.toHaveBeenCalled();
  });

  it('should degrade to null when reverse geocoding resolves null', async () => {
    mockReverseGeocodeCity.mockResolvedValue(null);

    const handle = await renderFocusedCity({ lat: 0.5, lng: 0.5 }, true);

    expect(handle.current).toBeNull();
  });
});
