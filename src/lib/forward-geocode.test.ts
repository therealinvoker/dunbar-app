/// <reference types="jest" />
import {
  __clearForwardGeocodeCache,
  forwardGeocode,
  parseForwardGeocode,
} from './forward-geocode';

// The desktop-shell check gates the main-process bridge; drive it per test.
let mockIsDesktop = true;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktop,
}));

type GeoWindow = {
  __dunbarForwardGeocode?: unknown;
  fetch?: unknown;
};

const w = globalThis as unknown as GeoWindow;
const CALGARY = { lat: 51.0453, lng: -114.0581 };

beforeEach(() => {
  mockIsDesktop = true;
  delete w.__dunbarForwardGeocode;
  w.fetch = undefined;
  __clearForwardGeocodeCache();
});

describe('parseForwardGeocode', () => {
  it('should parse the first Nominatim hit into a coordinate + bounds', () => {
    const parsed = parseForwardGeocode([
      { lat: '51.0453', lon: '-114.0581', boundingbox: ['50.8', '51.2', '-114.3', '-113.8'] },
    ]);

    expect(parsed).toEqual({
      lat: 51.0453,
      lng: -114.0581,
      bounds: { south: 50.8, north: 51.2, west: -114.3, east: -113.8 },
    });
  });

  it('should reject an empty payload and Null-Island coordinates', () => {
    const empty = parseForwardGeocode([]);
    const nullIsland = parseForwardGeocode([{ lat: '0', lon: '0' }]);

    expect(empty).toBeNull();
    expect(nullIsland).toBeNull();
  });
});

describe('forwardGeocode ▸ desktop bridge preference', () => {
  it('should prefer the desktop bridge and NOT touch fetch when the bridge is installed', async () => {
    const bridge = jest.fn().mockResolvedValue({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    w.__dunbarForwardGeocode = bridge;
    const fetchSpy = jest.fn();
    w.fetch = fetchSpy;

    const result = await forwardGeocode('Calgary');

    expect(result).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    expect(bridge).toHaveBeenCalledWith('Calgary');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should validate the bridge bounds and drop a malformed box to null', async () => {
    w.__dunbarForwardGeocode = jest
      .fn()
      .mockResolvedValue({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: { south: 'x' } });

    const result = await forwardGeocode('Calgary');

    expect(result).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
  });

  it('should cache a positive bridge result so a repeat query does not call the bridge again', async () => {
    const bridge = jest.fn().mockResolvedValue({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    w.__dunbarForwardGeocode = bridge;

    const first = await forwardGeocode('Calgary');
    const second = await forwardGeocode('calgary'); // same normalized key

    expect(first).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    expect(second).toEqual(first);
    expect(bridge).toHaveBeenCalledTimes(1);
  });

  it('should NOT cache a null bridge result so a later search can retry', async () => {
    const bridge = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    w.__dunbarForwardGeocode = bridge;

    const first = await forwardGeocode('Calgary');
    const second = await forwardGeocode('Calgary');

    expect(first).toBeNull();
    expect(second).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
    expect(bridge).toHaveBeenCalledTimes(2);
  });

  it('should never throw when the bridge rejects (resolves to null)', async () => {
    w.__dunbarForwardGeocode = jest.fn().mockRejectedValue(new Error('boom'));

    const result = await forwardGeocode('Calgary');

    expect(result).toBeNull();
  });
});

describe('forwardGeocode ▸ browser fetch fallback', () => {
  it('should use fetch when NOT in the desktop shell even if a bridge is present', async () => {
    mockIsDesktop = false;
    const bridge = jest.fn();
    w.__dunbarForwardGeocode = bridge;
    const fetchSpy = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ lat: '51.0453', lon: '-114.0581' }],
    });
    w.fetch = fetchSpy;

    const result = await forwardGeocode('Calgary');

    expect(bridge).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
  });

  it('should use fetch on the desktop shell when the bridge is not installed', async () => {
    const fetchSpy = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ lat: '51.0453', lon: '-114.0581' }],
    });
    w.fetch = fetchSpy;

    const result = await forwardGeocode('Calgary');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ lat: CALGARY.lat, lng: CALGARY.lng, bounds: null });
  });

  it('should never throw and should not cache when fetch rejects', async () => {
    const fetchSpy = jest.fn().mockRejectedValue(new Error('offline'));
    w.fetch = fetchSpy;

    const first = await forwardGeocode('Calgary');
    // A transient failure is not cached, so a second call retries fetch.
    const second = await forwardGeocode('Calgary');

    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('should resolve to null when there is no fetch at all', async () => {
    mockIsDesktop = false;
    w.fetch = undefined;

    const result = await forwardGeocode('Calgary');

    expect(result).toBeNull();
  });
});
