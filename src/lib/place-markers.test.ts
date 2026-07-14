/// <reference types="jest" />
import {
  buildPlaceMarkers,
  DEFAULT_CAMERA,
  initialCameraTarget,
  INITIAL_PLACE_ZOOM,
  isPlaceholderLocation,
  isUsableCoord,
  normalizePlaceKey,
  partitionFocusedMarkers,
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

describe('partitionFocusedMarkers', () => {
  it('should split the focused pin from the rest, preserving order', () => {
    const { base, focused } = partitionFocusedMarkers([
      { location: 'A', lat: 1, lng: 1 },
      { location: 'B', lat: 2, lng: 2, focused: true },
      { location: 'C', lat: 3, lng: 3 },
    ]);

    expect(base.map((m) => m.location)).toEqual(['A', 'C']);
    expect(focused.map((m) => m.location)).toEqual(['B']);
  });

  it('should return an empty focused group when nothing is focused', () => {
    const { base, focused } = partitionFocusedMarkers([
      { location: 'A', lat: 1, lng: 1 },
      { location: 'B', lat: 2, lng: 2 },
    ]);

    expect(base).toHaveLength(2);
    expect(focused).toEqual([]);
  });

  it('should return empty groups for no markers', () => {
    const { base, focused } = partitionFocusedMarkers([]);

    expect(base).toEqual([]);
    expect(focused).toEqual([]);
  });
});

describe('initialCameraTarget', () => {
  const markers = [
    { location: 'Teppan Village, Kihei', lat: 20.72, lng: -156.45 },
    { location: 'Blue Bottle, SF', lat: 37.77, lng: -122.41 },
  ];

  it('should center on the preferred place when it has a usable marker', () => {
    const result = initialCameraTarget('Blue Bottle, SF', markers);

    expect(result).toMatchObject({ latitude: 37.77, longitude: -122.41 });
    expect(result.zoom).toBe(INITIAL_PLACE_ZOOM);
  });

  it('should match the preferred place ignoring case/entity/whitespace differences', () => {
    const result = initialCameraTarget('  teppan   village,  kihei ', markers);

    expect(result).toMatchObject({ latitude: 20.72, longitude: -156.45 });
  });

  it('should fall back to the first usable marker when the preferred place has no marker', () => {
    const result = initialCameraTarget('Somewhere Ungeocoded', markers);

    expect(result).toMatchObject({ latitude: 20.72, longitude: -156.45 });
  });

  it('should fall back to the first usable marker when no preferred place is given', () => {
    const result = initialCameraTarget(undefined, markers);

    expect(result).toMatchObject({ latitude: 20.72, longitude: -156.45 });
  });

  it('should fall back to the neutral default (never 0,0) when there are no markers', () => {
    const result = initialCameraTarget('Teppan Village, Kihei', []);

    expect(result).toEqual(DEFAULT_CAMERA);
    expect(isUsableCoord(result.latitude, result.longitude)).toBe(true);
  });

  it('should skip a preferred/first marker sitting on Null Island', () => {
    const result = initialCameraTarget('Bad Place', [
      { location: 'Bad Place', lat: 0, lng: 0 },
      { location: 'Good Place', lat: 40, lng: -70 },
    ]);

    expect(result).toMatchObject({ latitude: 40, longitude: -70 });
  });
});
