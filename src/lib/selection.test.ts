/// <reference types="jest" />
import { addSelection, toggleSelection } from './selection';

describe('toggleSelection', () => {
  it('should add an id that is not yet selected', () => {
    const result = toggleSelection(new Set<string>(), 'a');

    expect([...result]).toEqual(['a']);
  });

  it('should remove an id that is already selected', () => {
    const result = toggleSelection(new Set(['a', 'b']), 'a');

    expect([...result].sort()).toEqual(['b']);
  });

  it('should leave the other selected ids untouched', () => {
    const result = toggleSelection(new Set(['a', 'b', 'c']), 'b');

    expect([...result].sort()).toEqual(['a', 'c']);
  });

  it('should return a new set without mutating the input', () => {
    const input = new Set(['a']);

    const result = toggleSelection(input, 'b');

    expect(result).not.toBe(input);
    expect([...input]).toEqual(['a']);
  });
});

describe('addSelection', () => {
  it('should add an id to an empty selection', () => {
    const result = addSelection(new Set<string>(), 'a');

    expect([...result]).toEqual(['a']);
  });

  it('should keep an already-selected id selected exactly once', () => {
    const result = addSelection(new Set(['a']), 'a');

    expect([...result]).toEqual(['a']);
  });

  it('should preserve the existing selection when adding a new id', () => {
    const result = addSelection(new Set(['a']), 'b');

    expect([...result].sort()).toEqual(['a', 'b']);
  });

  it('should return a new set without mutating the input', () => {
    const input = new Set(['a']);

    const result = addSelection(input, 'b');

    expect(result).not.toBe(input);
    expect([...input]).toEqual(['a']);
  });
});
