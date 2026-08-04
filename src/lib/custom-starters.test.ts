/// <reference types="jest" />
import {
  addCustomStarter,
  MAX_CUSTOM_STARTERS,
  normalizeCustomStarters,
  parseCustomStarters,
  removeCustomStarter,
  serializeCustomStarters,
  updateCustomStarter,
} from './custom-starters';

describe('normalizeCustomStarters', () => {
  it('should trim entries and drop blank ones', () => {
    const cleaned = normalizeCustomStarters(['  Hey there  ', '   ', 'Miss you']);

    expect(cleaned).toEqual(['Hey there', 'Miss you']);
  });

  it('should drop exact (trimmed) duplicates keeping the first', () => {
    const cleaned = normalizeCustomStarters(['Hi', 'Hi ', ' Hi']);

    expect(cleaned).toEqual(['Hi']);
  });

  it('should ignore non-string entries', () => {
    const cleaned = normalizeCustomStarters(['Real', 42, null, { a: 1 }, 'Also real'] as unknown[]);

    expect(cleaned).toEqual(['Real', 'Also real']);
  });

  it('should cap the list at MAX_CUSTOM_STARTERS', () => {
    const many = Array.from({ length: MAX_CUSTOM_STARTERS + 10 }, (_, i) => `starter ${i}`);

    const cleaned = normalizeCustomStarters(many);

    expect(cleaned).toHaveLength(MAX_CUSTOM_STARTERS);
    expect(cleaned[0]).toBe('starter 0');
  });
});

describe('parseCustomStarters', () => {
  it('should return [] for undefined / null / empty', () => {
    const fromUndefined = parseCustomStarters(undefined);
    const fromNull = parseCustomStarters(null);
    const fromEmpty = parseCustomStarters('');

    expect(fromUndefined).toEqual([]);
    expect(fromNull).toEqual([]);
    expect(fromEmpty).toEqual([]);
  });

  it('should return [] for malformed JSON', () => {
    const parsed = parseCustomStarters('not json [');

    expect(parsed).toEqual([]);
  });

  it('should return [] for non-array JSON', () => {
    const parsed = parseCustomStarters('{"a":1}');

    expect(parsed).toEqual([]);
  });

  it('should parse and normalize a valid array', () => {
    const parsed = parseCustomStarters(JSON.stringify(['  A ', 'A', 'B']));

    expect(parsed).toEqual(['A', 'B']);
  });
});

describe('serializeCustomStarters', () => {
  it('should round-trip through parse', () => {
    const serialized = serializeCustomStarters(['  A ', 'A', '', 'B']);

    const parsed = parseCustomStarters(serialized);

    expect(parsed).toEqual(['A', 'B']);
  });
});

describe('addCustomStarter', () => {
  it('should append a new trimmed entry', () => {
    const next = addCustomStarter(['A'], '  B  ');

    expect(next).toEqual(['A', 'B']);
  });

  it('should ignore a blank add', () => {
    const next = addCustomStarter(['A'], '   ');

    expect(next).toEqual(['A']);
  });

  it('should ignore a duplicate add', () => {
    const next = addCustomStarter(['A'], 'A');

    expect(next).toEqual(['A']);
  });

  it('should not grow past the cap', () => {
    const full = Array.from({ length: MAX_CUSTOM_STARTERS }, (_, i) => `s${i}`);

    const next = addCustomStarter(full, 'one more');

    expect(next).toHaveLength(MAX_CUSTOM_STARTERS);
    expect(next).not.toContain('one more');
  });
});

describe('removeCustomStarter', () => {
  it('should remove the entry at the given index', () => {
    const next = removeCustomStarter(['A', 'B', 'C'], 1);

    expect(next).toEqual(['A', 'C']);
  });

  it('should be a no-op for an out-of-range index', () => {
    const next = removeCustomStarter(['A', 'B'], 9);

    expect(next).toEqual(['A', 'B']);
  });
});

describe('updateCustomStarter', () => {
  it('should replace the entry at the given index (trimmed)', () => {
    const next = updateCustomStarter(['A', 'B'], 0, '  Z ');

    expect(next).toEqual(['Z', 'B']);
  });

  it('should drop the row when edited to empty', () => {
    const next = updateCustomStarter(['A', 'B'], 0, '   ');

    expect(next).toEqual(['B']);
  });

  it('should de-duplicate when an edit collides with another entry', () => {
    const next = updateCustomStarter(['A', 'B'], 1, 'A');

    expect(next).toEqual(['A']);
  });
});
