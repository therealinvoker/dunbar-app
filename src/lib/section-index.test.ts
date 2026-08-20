/// <reference types="jest" />

import {
  ALPHABET,
  buildSectionedRows,
  firstNameOf,
  resolveLetterRowIndex,
  SECTION_HEADER_HEIGHT,
  SECTION_ROW_HEIGHT,
  sectionLetter,
  type SectionRow,
} from './section-index';

type Contact = { name: string };
const getName = (c: Contact) => c.name;

describe('firstNameOf', () => {
  it('should return the given name from a first-last name', () => {
    const first = firstNameOf('Tara Finnegan');

    expect(first).toBe('Tara');
  });

  it('should return the given name from a last-first comma form', () => {
    const first = firstNameOf('Finnegan, Tara');

    expect(first).toBe('Tara');
  });

  it('should fall back to the trimmed raw name when nothing survives cleaning', () => {
    const first = firstNameOf('  42  ');

    expect(first).toBe('42');
  });
});

describe('sectionLetter', () => {
  it('should be the uppercased first letter of the given name', () => {
    const letter = sectionLetter('tara finnegan');

    expect(letter).toBe('T');
  });

  it('should section a last-first input by its given name, not the surname', () => {
    const letter = sectionLetter('Finnegan, Tara');

    expect(letter).toBe('T');
  });

  it('should bucket digit-led names under #', () => {
    const letter = sectionLetter('2Pac');

    expect(letter).toBe('#');
  });

  it('should bucket symbol-only names under #', () => {
    const letter = sectionLetter('***');

    expect(letter).toBe('#');
  });

  // The A–Z bar has no accented sections, so an accented given name folds onto its
  // base letter instead of dropping into `#`. Scripts with no Latin base letter have
  // nowhere to fold and keep bucketing under `#`.
  it('should file an accented given name under its base letter', () => {
    const letter = sectionLetter('Émile Zola');

    expect(letter).toBe('E');
  });

  it('should file a combining-mark spelling under the same letter as the precomposed one', () => {
    const combining = sectionLetter('E\u0301mile Zola');

    expect(combining).toBe(sectionLetter('\u00c9mile Zola'));
  });

  it('should bucket a non-Latin given name under #', () => {
    const letter = sectionLetter('Анна Иванова');

    expect(letter).toBe('#');
  });

  it('should keep sectioning a non-Latin name by its GIVEN name', () => {
    const first = firstNameOf('小明 王');

    expect(first).toBe('小明');
  });
});

describe('buildSectionedRows', () => {
  it('should sort members A-Z by first name, not by the incoming order', () => {
    const members: Contact[] = [
      { name: 'Bea Adams' },
      { name: 'Ada Zephyr' },
      { name: 'Cara Bell' },
    ];

    const { rows } = buildSectionedRows(members, getName);
    const names = rows.filter((r): r is Extract<SectionRow<Contact>, { type: 'row' }> => r.type === 'row').map((r) => r.person.name);

    expect(names).toEqual(['Ada Zephyr', 'Bea Adams', 'Cara Bell']);
  });

  // Sorting on the given name ALONE left every same-first-name group in whatever
  // order the caller happened to pass, so the same ring could assemble two ways —
  // which is also what made an incremental rebuild impossible to prove correct
  // against a full one (see `section-index-cache`). Ties now fall to the full name.
  it('should break same-given-name ties by full name, so the order is total', () => {
    const members: Contact[] = [
      { name: 'John Smith' },
      { name: 'John Adams' },
      { name: 'John Brown' },
    ];

    const { rows } = buildSectionedRows(members, getName);
    const names = rows.filter((r): r is Extract<SectionRow<Contact>, { type: 'row' }> => r.type === 'row').map((r) => r.person.name);

    expect(names).toEqual(['John Adams', 'John Brown', 'John Smith']);
  });

  it('should order fully-identical names by id so a rebuild is deterministic', () => {
    const members = [
      { name: 'Sam Kay', id: 'b' },
      { name: 'Sam Kay', id: 'a' },
    ];

    const { rows } = buildSectionedRows(members, (m) => m.name, (m) => m.id);
    const ids = rows.filter((r) => r.type === 'row').map((r) => r.person.id);

    expect(ids).toEqual(['a', 'b']);
  });

  it('should sort a last-first input by its given name', () => {
    const members: Contact[] = [
      { name: 'Zephyr, Ada' },
      { name: 'Adams, Bob' },
    ];

    const { rows, letters } = buildSectionedRows(members, getName);
    const names = rows.filter((r): r is Extract<SectionRow<Contact>, { type: 'row' }> => r.type === 'row').map((r) => r.person.name);

    expect(names).toEqual(['Zephyr, Ada', 'Adams, Bob']);
    expect(letters).toEqual(['A', 'B']);
  });

  it('should insert one header per new first-name letter and record sticky indices', () => {
    const members: Contact[] = [
      { name: 'Ada Zephyr' },
      { name: 'Alan Turing' },
      { name: 'Bea Adams' },
    ];

    const { rows, stickyHeaderIndices, letters } = buildSectionedRows(members, getName);

    expect(rows.map((r) => (r.type === 'header' ? `H:${r.letter}` : 'row'))).toEqual([
      'H:A',
      'row',
      'row',
      'H:B',
      'row',
    ]);
    expect(stickyHeaderIndices).toEqual([0, 3]);
    expect(letters).toEqual(['A', 'B']);
  });

  it('should bucket digits/symbols under a single # section', () => {
    const members: Contact[] = [
      { name: 'Mona Lisa' },
      { name: '2Pac' },
      { name: '007 Bond' },
    ];

    const { rows, letters, letterToRowIndex } = buildSectionedRows(members, getName);
    const hashRows = rows.filter((r) => r.type === 'row' && (r.person.name === '2Pac' || r.person.name === '007 Bond'));

    expect(letters).toContain('#');
    expect(letters.filter((l) => l === '#')).toHaveLength(1);
    // '#' sorts before letters, so the # header is first.
    expect(letterToRowIndex['#']).toBe(0);
    expect(hashRows).toHaveLength(2);
  });

  it('should compute prefix-sum offsets from header and row heights', () => {
    const members: Contact[] = [
      { name: 'Ada Zephyr' },
      { name: 'Bea Adams' },
    ];

    const { rows, offsets } = buildSectionedRows(members, getName);

    expect(offsets).toHaveLength(rows.length + 1);
    expect(offsets[0]).toBe(0);
    // header, row, header, row
    expect(offsets[1]).toBe(SECTION_HEADER_HEIGHT);
    expect(offsets[2]).toBe(SECTION_HEADER_HEIGHT + SECTION_ROW_HEIGHT);
    expect(offsets[3]).toBe(SECTION_HEADER_HEIGHT * 2 + SECTION_ROW_HEIGHT);
    expect(offsets[4]).toBe(SECTION_HEADER_HEIGHT * 2 + SECTION_ROW_HEIGHT * 2);
  });

  it('should map each present letter to its header row index', () => {
    const members: Contact[] = [
      { name: 'Ada Zephyr' },
      { name: 'Cara Bell' },
    ];

    const { letterToRowIndex } = buildSectionedRows(members, getName);

    expect(letterToRowIndex).toEqual({ A: 0, C: 2 });
  });

  it('should return an empty model for no members', () => {
    const { rows, stickyHeaderIndices, offsets, letters } = buildSectionedRows([], getName);

    expect(rows).toEqual([]);
    expect(stickyHeaderIndices).toEqual([]);
    expect(offsets).toEqual([0]);
    expect(letters).toEqual([]);
  });
});

describe('resolveLetterRowIndex', () => {
  const letterToRowIndex = { A: 0, C: 2, M: 4 };

  it('should resolve a present letter to its header row index', () => {
    const idx = resolveLetterRowIndex('C', letterToRowIndex);

    expect(idx).toBe(2);
  });

  it('should jump forward to the next present section for a missing letter', () => {
    const idx = resolveLetterRowIndex('B', letterToRowIndex);

    expect(idx).toBe(2);
  });

  it('should fall back to the closest earlier section when nothing follows', () => {
    const idx = resolveLetterRowIndex('#', letterToRowIndex);

    expect(idx).toBe(4);
  });

  it('should return null when there are no sections at all', () => {
    const idx = resolveLetterRowIndex('A', {});

    expect(idx).toBeNull();
  });
});

describe('ALPHABET', () => {
  it('should be A-Z followed by a trailing # bucket', () => {
    expect(ALPHABET).toHaveLength(27);
    expect(ALPHABET[0]).toBe('A');
    expect(ALPHABET[25]).toBe('Z');
    expect(ALPHABET[26]).toBe('#');
  });
});
