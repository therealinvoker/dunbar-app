/// <reference types="jest" />
import {
  buildPlaceMarkers,
  isPlaceholderLocation,
  isUsableCoord,
  markersCamera,
  normalizePlaceKey,
  placesNeedingGeocode,
  RETRY_FAILED_AFTER_MS,
  type CachedPlaceCoord,
} from './place-markers';

const NOW = new Date(2024, 5, 1, 12, 0, 0).getTime();

function ok(location: string, lat: number, lng: number, geocodedAt = NOW): CachedPlaceCoord {
  return { location, lat, lng, status: 'ok', geocodedAt };
}

function failed(location: string, geocodedAt = NOW): CachedPlaceCoord {
  return { location, lat: null, lng: null, status: 'failed', geocodedAt };
}

describe('isPlaceholderLocation', () => {
  it('should treat blank and whitespace-only values as placeholders', () => {
    expect(isPlaceholderLocation(undefined)).toBe(true);
    expect(isPlaceholderLocation(null)).toBe(true);
    expect(isPlaceholderLocation('')).toBe(true);
    expect(isPlaceholderLocation('   ')).toBe(true);
  });

  it('should treat known placeholder tokens as placeholders, case/format-insensitively', () => {
    const tokens = ['TBD', 'tbd', 'T.B.D.', 'N/A', 'n/a', 'TBA', 'unknown', '-'];

    for (const token of tokens) {
      expect(isPlaceholderLocation(token)).toBe(true);
    }
  });

  it('should treat a real place as geocodable', () => {
    expect(isPlaceholderLocation('Blue Bottle Coffee')).toBe(false);
    expect(isPlaceholderLocation('123 Main St, Vancouver')).toBe(false);
  });
});

describe('isUsableCoord', () => {
  it('should reject null, undefined, and non-finite coordinates', () => {
    expect(isUsableCoord(null, null)).toBe(false);
    expect(isUsableCoord(undefined, undefined)).toBe(false);
    expect(isUsableCoord(Number.NaN, 5)).toBe(false);
    expect(isUsableCoord(5, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('should reject Null-Island (0,0) and near-zero coordinates', () => {
    expect(isUsableCoord(0, 0)).toBe(false);
    expect(isUsableCoord(0.00001, -0.00002)).toBe(false);
  });

  it('should accept a real coordinate, including ones with a zero on one axis', () => {
    expect(isUsableCoord(37.77, -122.41)).toBe(true);
    expect(isUsableCoord(0, -122.41)).toBe(true);
    expect(isUsableCoord(51.5, 0)).toBe(true);
  });
});

describe('normalizePlaceKey', () => {
  it('should return an empty string for blank/nullish input', () => {
    expect(normalizePlaceKey(undefined)).toBe('');
    expect(normalizePlaceKey(null)).toBe('');
    expect(normalizePlaceKey('   ')).toBe('');
  });

  it('should trim, collapse whitespace, and lowercase', () => {
    const result = normalizePlaceKey('  Teppan   Village,  Kihei  ');

    expect(result).toBe('teppan village, kihei');
  });

  it('should HTML-decode so encoded and decoded forms match', () => {
    const encoded = normalizePlaceKey('Joe&#39;s &amp; Sons');
    const decoded = normalizePlaceKey("Joe's & Sons");

    expect(encoded).toBe("joe's & sons");
    expect(encoded).toBe(decoded);
  });

  it('should treat case and whitespace variants of the same place as equal', () => {
    const a = normalizePlaceKey('Teppan Village, 4293 Mountain Square #301');
    const b = normalizePlaceKey('teppan village,  4293 mountain square #301 ');

    expect(a).toBe(b);
  });
});

describe('placesNeedingGeocode', () => {
  it('should return all places when nothing is cached', () => {
    const result = placesNeedingGeocode(['Blue Bottle', 'Park'], [], { now: NOW });

    expect(result).toEqual(['Blue Bottle', 'Park']);
  });

  it('should skip places already cached as ok', () => {
    const result = placesNeedingGeocode(['Blue Bottle', 'Park'], [ok('Park', 1, 2)], { now: NOW });

    expect(result).toEqual(['Blue Bottle']);
  });

  it('should skip recently-failed places', () => {
    const cached = [failed('Nowhere', NOW - 1000)];

    const result = placesNeedingGeocode(['Nowhere'], cached, { now: NOW });

    expect(result).toEqual([]);
  });

  it('should retry a failed place once it is old enough', () => {
    const cached = [failed('Nowhere', NOW - RETRY_FAILED_AFTER_MS - 1)];

    const result = placesNeedingGeocode(['Nowhere'], cached, { now: NOW });

    expect(result).toEqual(['Nowhere']);
  });

  it('should collapse duplicate places in the input', () => {
    const result = placesNeedingGeocode(['Cafe', 'Cafe', 'Park'], [], { now: NOW });

    expect(result).toEqual(['Cafe', 'Park']);
  });

  it('should preserve input order', () => {
    const result = placesNeedingGeocode(['Zoo', 'Aquarium'], [], { now: NOW });

    expect(result).toEqual(['Zoo', 'Aquarium']);
  });

  it('should never queue placeholder locations for geocoding', () => {
    const result = placesNeedingGeocode(['TBD', 'N/A', '-', 'Park'], [], { now: NOW });

    expect(result).toEqual(['Park']);
  });
});

describe('buildPlaceMarkers', () => {
  it('should return no markers when nothing is cached', () => {
    const result = buildPlaceMarkers(['Park'], []);

    expect(result).toEqual([]);
  });

  it('should build a marker for an ok-cached place', () => {
    const result = buildPlaceMarkers(['Park'], [ok('Park', 37.77, -122.41)]);

    expect(result).toEqual([{ location: 'Park', lat: 37.77, lng: -122.41 }]);
  });

  it('should omit failed places', () => {
    const result = buildPlaceMarkers(['Park', 'Nowhere'], [ok('Park', 1, 2), failed('Nowhere')]);

    expect(result).toEqual([{ location: 'Park', lat: 1, lng: 2 }]);
  });

  it('should ignore cache rows for places no longer present', () => {
    const result = buildPlaceMarkers(['Park'], [ok('Park', 1, 2), ok('Old Place', 9, 9)]);

    expect(result.map((m) => m.location)).toEqual(['Park']);
  });

  it('should follow the order of places', () => {
    const cached = [ok('B', 1, 1), ok('A', 2, 2)];

    const result = buildPlaceMarkers(['A', 'B'], cached);

    expect(result.map((m) => m.location)).toEqual(['A', 'B']);
  });

  it('should skip an ok row with non-finite coordinates', () => {
    const cached: CachedPlaceCoord[] = [
      { location: 'Bad', lat: Number.NaN, lng: 5, status: 'ok', geocodedAt: NOW },
    ];

    const result = buildPlaceMarkers(['Bad'], cached);

    expect(result).toEqual([]);
  });

  it('should skip an ok row cached at Null Island (0,0)', () => {
    const result = buildPlaceMarkers(['TBD'], [ok('TBD', 0, 0)]);

    expect(result).toEqual([]);
  });

  it('should never pin a placeholder location even if it has cached coords', () => {
    const result = buildPlaceMarkers(['TBD', 'Park'], [ok('TBD', 4.5, 5.5), ok('Park', 1, 2)]);

    expect(result).toEqual([{ location: 'Park', lat: 1, lng: 2 }]);
  });

  it('should tint the focused place with the focused color and others muted', () => {
    const cached = [ok('Park', 1, 1), ok('Cafe', 2, 2)];

    const result = buildPlaceMarkers(['Park', 'Cafe'], cached, {
      focusedPlace: 'Park',
      focusedColor: '#FOCUS',
      mutedColor: '#MUTED',
    });
    const park = result.find((m) => m.location === 'Park');
    const cafe = result.find((m) => m.location === 'Cafe');

    expect(park).toMatchObject({ focused: true, color: '#FOCUS' });
    expect(cafe).toMatchObject({ focused: false, color: '#MUTED' });
  });

  it('should order the focused marker last so it draws on top', () => {
    const cached = [ok('A', 1, 1), ok('B', 2, 2), ok('C', 3, 3)];

    const result = buildPlaceMarkers(['A', 'B', 'C'], cached, {
      focusedPlace: 'A',
      focusedColor: '#FOCUS',
      mutedColor: '#MUTED',
    });

    expect(result.map((m) => m.location)).toEqual(['B', 'C', 'A']);
  });

  it('should preserve place order among non-focused markers', () => {
    const cached = [ok('A', 1, 1), ok('B', 2, 2), ok('C', 3, 3)];

    const result = buildPlaceMarkers(['A', 'B', 'C'], cached, {
      focusedPlace: 'B',
      focusedColor: '#FOCUS',
      mutedColor: '#MUTED',
    });

    expect(result.map((m) => m.location)).toEqual(['A', 'C', 'B']);
  });

  it('should leave markers untinted and unordered without a focus', () => {
    const cached = [ok('A', 1, 1), ok('B', 2, 2)];

    const result = buildPlaceMarkers(['A', 'B'], cached);

    expect(result).toEqual([
      { location: 'A', lat: 1, lng: 1 },
      { location: 'B', lat: 2, lng: 2 },
    ]);
  });
});

describe('markersCamera', () => {
  it('should return null for no markers', () => {
    const result = markersCamera([]);

    expect(result).toBeNull();
  });

  it('should center on the single marker', () => {
    const result = markersCamera([{ location: 'A', lat: 40, lng: -70 }]);

    expect(result).toMatchObject({ latitude: 40, longitude: -70 });
  });

  it('should center on the bounding-box midpoint of several markers', () => {
    const result = markersCamera([
      { location: 'A', lat: 10, lng: 20 },
      { location: 'B', lat: 30, lng: 40 },
    ]);

    expect(result?.latitude).toBe(20);
    expect(result?.longitude).toBe(30);
  });

  it('should keep zoom within bounds', () => {
    const result = markersCamera([
      { location: 'A', lat: -80, lng: -170 },
      { location: 'B', lat: 80, lng: 170 },
    ]);
    const zoom = result?.zoom ?? 0;

    expect(zoom).toBeGreaterThanOrEqual(2);
    expect(zoom).toBeLessThanOrEqual(16);
  });

  it('should zoom in closer for a tight cluster than a wide spread', () => {
    const tight = markersCamera([
      { location: 'A', lat: 37.77, lng: -122.41 },
      { location: 'B', lat: 37.78, lng: -122.42 },
    ]);
    const wide = markersCamera([
      { location: 'A', lat: 10, lng: 10 },
      { location: 'B', lat: 50, lng: 50 },
    ]);

    expect(tight?.zoom ?? 0).toBeGreaterThan(wide?.zoom ?? 0);
  });
});
