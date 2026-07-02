/// <reference types="jest" />
import { isNumericOnlyName, prettifyLocalPartName } from './format';

describe('prettifyLocalPartName', () => {
  it('should split a dotted local-part into a spaced, title-cased name', () => {
    const result = prettifyLocalPartName('leah.vanidestine');

    expect(result).toBe('Leah Vanidestine');
  });

  it('should title-case each part of a dotted local-part', () => {
    const result = prettifyLocalPartName('lindsay.staniforth');

    expect(result).toBe('Lindsay Staniforth');
  });

  it('should split on an underscore separator', () => {
    const result = prettifyLocalPartName('first_last');

    expect(result).toBe('First Last');
  });

  it('should drop digits and symbols from each part', () => {
    const result = prettifyLocalPartName('john.doe2024');

    expect(result).toBe('John Doe');
  });

  it('should leave an already-spaced name unchanged', () => {
    const result = prettifyLocalPartName('Sasha Krasnov');

    expect(result).toBe('Sasha Krasnov');
  });

  it('should leave a single-word handle unchanged', () => {
    const result = prettifyLocalPartName('madonna');

    expect(result).toBe('madonna');
  });

  it('should leave a single non-splittable token unchanged', () => {
    const result = prettifyLocalPartName('noreply');

    expect(result).toBe('noreply');
  });

  it('should leave a value containing an "@" unchanged', () => {
    const result = prettifyLocalPartName('leah.vanidestine@example.com');

    expect(result).toBe('leah.vanidestine@example.com');
  });
});

describe('isNumericOnlyName', () => {
  it('should treat a bare phone number as numeric-only', () => {
    const result = isNumericOnlyName('16042395733');

    expect(result).toBe(true);
  });

  it('should treat a formatted phone number as numeric-only', () => {
    const result = isNumericOnlyName('+1 (604) 239-5733');

    expect(result).toBe(true);
  });

  it('should keep a plain name with letters', () => {
    const result = isNumericOnlyName('John');

    expect(result).toBe(false);
  });

  it('should keep a name that mixes letters and digits', () => {
    const result = isNumericOnlyName('John 2');

    expect(result).toBe(false);
  });

  it('should treat an empty string as numeric-only', () => {
    const result = isNumericOnlyName('');

    expect(result).toBe(true);
  });

  it('should treat a whitespace-only string as numeric-only', () => {
    const result = isNumericOnlyName('   ');

    expect(result).toBe(true);
  });

  it('should keep a non-latin name that has no ASCII letters', () => {
    const result = isNumericOnlyName('李伟');

    expect(result).toBe(false);
  });
});
