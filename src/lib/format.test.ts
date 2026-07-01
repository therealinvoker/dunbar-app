/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { prettifyLocalPartName } from './format';

describe('prettifyLocalPartName', () => {
  it('should split a dotted local-part into a spaced, title-cased name', () => {
    const result = prettifyLocalPartName('leah.vanidestine');

    assert.equal(result, 'Leah Vanidestine');
  });

  it('should title-case each part of a dotted local-part', () => {
    const result = prettifyLocalPartName('lindsay.staniforth');

    assert.equal(result, 'Lindsay Staniforth');
  });

  it('should split on an underscore separator', () => {
    const result = prettifyLocalPartName('first_last');

    assert.equal(result, 'First Last');
  });

  it('should drop digits and symbols from each part', () => {
    const result = prettifyLocalPartName('john.doe2024');

    assert.equal(result, 'John Doe');
  });

  it('should leave an already-spaced name unchanged', () => {
    const result = prettifyLocalPartName('Sasha Krasnov');

    assert.equal(result, 'Sasha Krasnov');
  });

  it('should leave a single-word handle unchanged', () => {
    const result = prettifyLocalPartName('madonna');

    assert.equal(result, 'madonna');
  });

  it('should leave a single non-splittable token unchanged', () => {
    const result = prettifyLocalPartName('noreply');

    assert.equal(result, 'noreply');
  });

  it('should leave a value containing an "@" unchanged', () => {
    const result = prettifyLocalPartName('leah.vanidestine@example.com');

    assert.equal(result, 'leah.vanidestine@example.com');
  });
});
