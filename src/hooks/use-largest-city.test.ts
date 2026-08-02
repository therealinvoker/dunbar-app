/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { useLargestCity } from './use-largest-city';

const mockForwardGeocode = jest.fn();
jest.mock('@/lib/forward-geocode', () => ({
  forwardGeocode: (...a: unknown[]) => mockForwardGeocode(...a),
}));

/** A Nominatim-shaped result carrying just the ranking metadata under test. */
function geo(population: number | null, importance: number | null = null) {
  return { lat: 49, lng: -123, bounds: null, population, importance };
}

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderLargestCity(
  cities: readonly string[],
  enabled: boolean,
): Promise<{ current: string | undefined }> {
  const handle = { current: undefined as string | undefined };
  function Probe() {
    handle.current = useLargestCity(cities, enabled);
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
  mockForwardGeocode.mockReset();
});

describe('useLargestCity', () => {
  it('should short-circuit a single in-view city without geocoding', async () => {
    const handle = await renderLargestCity(['Whistler'], true);

    expect(handle.current).toBe('Whistler');
    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });

  it('should pick the largest by geocoder population across a multi-city viewport', async () => {
    mockForwardGeocode.mockImplementation(async (name: string) =>
      name === 'Vancouver' ? geo(662_000) : geo(13_000),
    );

    const handle = await renderLargestCity(['Whistler', 'Vancouver'], true);

    expect(handle.current).toBe('Vancouver');
    expect(mockForwardGeocode).toHaveBeenCalledWith('Whistler');
    expect(mockForwardGeocode).toHaveBeenCalledWith('Vancouver');
  });

  it('should fall back to the built-in metro map when the geocoder returns no metadata', async () => {
    // Mirrors the desktop bridge (point + bounds only, metadata null): the built-in
    // map still ranks Vancouver above Squamish.
    mockForwardGeocode.mockResolvedValue(geo(null, null));

    const handle = await renderLargestCity(['Squamish', 'Vancouver'], true);

    expect(handle.current).toBe('Vancouver');
  });

  it('should stay undefined and not geocode when disabled', async () => {
    const handle = await renderLargestCity(['Whistler', 'Vancouver'], false);

    expect(handle.current).toBeUndefined();
    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });
});
