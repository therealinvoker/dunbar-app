/// <reference types="jest" />
import { firstNameOf } from './broadcast';
import {
  buildNudgeTitle,
  NO_VARIANT,
  NUDGE_FALLBACK_TITLE,
  SINGLE_NUDGE_TITLES,
} from './nudge-copy';

describe('buildNudgeTitle', () => {
  it('should return the fallback title when there are no names', () => {
    const result = buildNudgeTitle([]);

    expect(result.title).toBe(NUDGE_FALLBACK_TITLE);
    expect(result.variantIndex).toBe(NO_VARIANT);
  });

  it('should fall back when names are only whitespace', () => {
    const result = buildNudgeTitle(['   ', '']);

    expect(result.title).toBe(NUDGE_FALLBACK_TITLE);
    expect(result.variantIndex).toBe(NO_VARIANT);
  });

  it('should name-drop a single person using a rotating variant', () => {
    const result = buildNudgeTitle(['Tara']);

    expect(result.variantIndex).toBe(0);
    expect(result.title).toBe(SINGLE_NUDGE_TITLES[0].replace('{Name}', 'Tara'));
    expect(result.title).toContain('Tara');
  });

  it('should join two people with an ampersand', () => {
    const result = buildNudgeTitle(['Tara', 'Noel']);

    expect(result.title).toBe('Say hey to Tara & Noel today? 👋');
    expect(result.variantIndex).toBe(NO_VARIANT);
  });

  it('should name the first two and count the rest for 3+ people', () => {
    const result = buildNudgeTitle(['Tara', 'Noel', 'Leah', 'Sam']);

    expect(result.title).toBe('Tara, Noel & 2 more are just a hello away.');
    expect(result.variantIndex).toBe(NO_VARIANT);
  });

  it('should read "1 more" for exactly three people', () => {
    const result = buildNudgeTitle(['Tara', 'Noel', 'Leah']);

    expect(result.title).toBe('Tara, Noel & 1 more are just a hello away.');
  });

  describe('single-person rotation', () => {
    it('should start at variant 0 when there is no previous index', () => {
      const result = buildNudgeTitle(['Tara']);

      expect(result.variantIndex).toBe(0);
    });

    it('should advance to the next variant given the previous one', () => {
      const result = buildNudgeTitle(['Tara'], { lastVariantIndex: 3 });

      expect(result.variantIndex).toBe(4);
    });

    it('should not repeat the immediately-previous variant', () => {
      const previous = 5;

      const result = buildNudgeTitle(['Tara'], { lastVariantIndex: previous });

      expect(result.variantIndex).not.toBe(previous);
    });

    it('should wrap from the last variant back to the first', () => {
      const last = SINGLE_NUDGE_TITLES.length - 1;

      const result = buildNudgeTitle(['Tara'], { lastVariantIndex: last });

      expect(result.variantIndex).toBe(0);
      expect(result.variantIndex).not.toBe(last);
    });

    it('should treat an out-of-range previous index as no previous', () => {
      const result = buildNudgeTitle(['Tara'], { lastVariantIndex: 999 });

      expect(result.variantIndex).toBe(0);
    });

    it('should substitute every {Name} occurrence', () => {
      SINGLE_NUDGE_TITLES.forEach((_, i) => {
        const previous = (i - 1 + SINGLE_NUDGE_TITLES.length) % SINGLE_NUDGE_TITLES.length;

        const result = buildNudgeTitle(['Tara'], { lastVariantIndex: previous });

        expect(result.variantIndex).toBe(i);
        expect(result.title).not.toContain('{Name}');
        expect(result.title).toContain('Tara');
      });
    });
  });

  describe('first-name extraction', () => {
    it('should build a title from cleaned first names', () => {
      const names = ['Finnegan, Tara @ Vancouver', 'Noel Pullen'].map(firstNameOf);

      const result = buildNudgeTitle(names);

      expect(result.title).toBe('Say hey to Tara & Noel today? 👋');
    });

    it('should name-drop the extracted first name for a single person', () => {
      const result = buildNudgeTitle([firstNameOf('Tara Finnegan')]);

      expect(result.title).toContain('Tara');
      expect(result.title).not.toContain('Finnegan');
    });
  });
});
