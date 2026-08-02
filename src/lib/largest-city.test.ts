/// <reference types="jest" />
import { pickLargestCity, type RankableCity } from './largest-city';

describe('pickLargestCity', () => {
  it('should return undefined for an empty list', () => {
    const result = pickLargestCity([]);

    expect(result).toBeUndefined();
  });

  it('should return the only city without any ranking', () => {
    const result = pickLargestCity([{ name: 'Whistler' }]);

    expect(result).toBe('Whistler');
  });

  it('should pick the highest-population city (population preferred)', () => {
    const cities: RankableCity[] = [
      { name: 'Whistler', population: 13_000 },
      { name: 'Vancouver', population: 662_000 },
      { name: 'Squamish', population: 20_000 },
    ];

    const result = pickLargestCity(cities);

    expect(result).toBe('Vancouver');
  });

  it('should prefer population over importance', () => {
    // Vancouver has only importance; Metropolis has a real population → population wins.
    const cities: RankableCity[] = [
      { name: 'Vancouver', importance: 0.9 },
      { name: 'Metropolis', population: 5_000_000 },
    ];

    const result = pickLargestCity(cities);

    expect(result).toBe('Metropolis');
  });

  it('should fall back to importance when no population is known', () => {
    const cities: RankableCity[] = [
      { name: 'Whistler', importance: 0.41 },
      { name: 'Vancouver', importance: 0.82 },
    ];

    const result = pickLargestCity(cities);

    expect(result).toBe('Vancouver');
  });

  it('should use the tiny built-in metro map ONLY as a last resort when metadata is missing', () => {
    // No population/importance at all (e.g. the desktop bridge returns neither):
    // the built-in map still ranks the one known metro above the small towns.
    const cities: RankableCity[] = [{ name: 'Whistler' }, { name: 'Vancouver' }, { name: 'Squamish' }];

    const result = pickLargestCity(cities);

    expect(result).toBe('Vancouver');
  });

  it('should keep the first (viewport-center) city when nothing can be ranked', () => {
    const cities: RankableCity[] = [{ name: 'Tinytown' }, { name: 'Otherville' }];

    const result = pickLargestCity(cities);

    expect(result).toBe('Tinytown');
  });

  it('should match the built-in metro map case- and whitespace-insensitively', () => {
    const cities: RankableCity[] = [{ name: 'squamish' }, { name: '  VANCOUVER  ' }];

    const result = pickLargestCity(cities);

    expect(result).toBe('  VANCOUVER  ');
  });
});
