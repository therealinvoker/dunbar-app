/// <reference types="jest" />
import { prettifyLocalPartName } from './format';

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
