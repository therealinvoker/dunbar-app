/// <reference types="jest" />
import {
  mergeMissingAddressComponents,
  selectAddressBackfillUpdates,
  shouldRunAddressBackfill,
  type StoredAddressState,
} from './contact-address';

describe('shouldRunAddressBackfill', () => {
  it('should run when it has never completed', () => {
    expect(shouldRunAddressBackfill(false, 0)).toBe(true);
    expect(shouldRunAddressBackfill(false, 5)).toBe(true);
  });

  it('should re-run when done but storage is still empty', () => {
    expect(shouldRunAddressBackfill(true, 0)).toBe(true);
  });

  it('should not run when done and addresses already exist', () => {
    expect(shouldRunAddressBackfill(true, 3)).toBe(false);
  });
});

describe('selectAddressBackfillUpdates', () => {
  const existing = new Map<string, StoredAddressState>([
    ['contact_a', { mailingAddress: null }],
    ['contact_b', { mailingAddress: '99 Kept Rd, Seattle, WA' }],
    ['contact_c', { mailingAddress: '   ' }],
  ]);

  it('should fill an existing person whose stored address is empty', () => {
    const updates = selectAddressBackfillUpdates(existing, [
      { id: 'contact_a', mailingAddress: '1 New St, Vancouver, BC' },
    ]);

    expect(updates).toEqual([{ id: 'contact_a', mailingAddress: '1 New St, Vancouver, BC' }]);
  });

  it('should NOT overwrite a person with a non-empty stored address', () => {
    const updates = selectAddressBackfillUpdates(existing, [
      { id: 'contact_b', mailingAddress: '1 Device Ave, Portland, OR' },
    ]);

    expect(updates).toEqual([]);
  });

  it('should treat a blank stored address as empty and fill it', () => {
    const updates = selectAddressBackfillUpdates(existing, [
      { id: 'contact_c', mailingAddress: '1 Device Ave, Portland, OR' },
    ]);

    expect(updates).toEqual([{ id: 'contact_c', mailingAddress: '1 Device Ave, Portland, OR' }]);
  });

  it('should skip ids that do not already exist as people', () => {
    const updates = selectAddressBackfillUpdates(existing, [
      { id: 'contact_unknown', mailingAddress: '1 Nowhere Ln' },
    ]);

    expect(updates).toEqual([]);
  });

  it('should de-duplicate by id, keeping the first-seen entry', () => {
    const updates = selectAddressBackfillUpdates(existing, [
      { id: 'contact_a', mailingAddress: 'First St' },
      { id: 'contact_a', mailingAddress: 'Second St' },
    ]);

    expect(updates).toEqual([{ id: 'contact_a', mailingAddress: 'First St' }]);
  });

  it('should skip incoming entries with no usable address', () => {
    const updates = selectAddressBackfillUpdates(existing, [{ id: 'contact_a', mailingAddress: '  ' }]);

    expect(updates).toEqual([]);
  });

  it('is idempotent: once filled, a re-run against the stored value yields nothing', () => {
    const filled = new Map<string, StoredAddressState>([
      ['contact_a', { mailingAddress: '1 New St, Vancouver, BC' }],
    ]);
    const updates = selectAddressBackfillUpdates(filled, [
      { id: 'contact_a', mailingAddress: '1 New St, Vancouver, BC' },
    ]);

    expect(updates).toEqual([]);
  });
});

describe('mergeMissingAddressComponents', () => {
  it('merges a city the existing street-only line is missing (the Paola case)', () => {
    const merged = mergeMissingAddressComponents(
      "8999B Trudy's landing",
      "8999B Trudy's landing, Whistler, BC",
    );

    expect(merged).toBe("8999B Trudy's landing, Whistler, BC");
  });

  it('appends a bare incoming city to a street-only existing line', () => {
    const merged = mergeMissingAddressComponents("8999B Trudy's landing", 'Whistler');

    expect(merged).toBe("8999B Trudy's landing, Whistler");
  });

  it('merges missing region + postal (and keeps the existing city)', () => {
    const merged = mergeMissingAddressComponents(
      '123 Main St, Whistler',
      '123 Main St, Whistler, BC V0N 1B1',
    );

    expect(merged).toBe('123 Main St, Whistler, BC, V0N 1B1');
  });

  it('leaves a full existing address unchanged when incoming adds nothing new', () => {
    const existing = '123 Main St, Vancouver, BC V6B 1A1, Canada';
    const merged = mergeMissingAddressComponents(existing, '123 Main St, Vancouver, BC V6B 1A1, Canada');

    expect(merged).toBe(existing);
  });

  it('never overwrites an existing component that differs from incoming', () => {
    const existing = '123 Main St, Vancouver, BC';
    const merged = mergeMissingAddressComponents(existing, '123 Main St, Burnaby, BC');

    // City already present → not appended/overwritten; nothing missing → unchanged.
    expect(merged).toBe(existing);
  });

  it('returns the existing line unchanged when incoming is blank', () => {
    expect(mergeMissingAddressComponents('123 Main St, Vancouver', '   ')).toBe(
      '123 Main St, Vancouver',
    );
    expect(mergeMissingAddressComponents('123 Main St, Vancouver', null)).toBe(
      '123 Main St, Vancouver',
    );
  });

  it('returns the incoming line when the existing address is blank (fill-empty)', () => {
    expect(mergeMissingAddressComponents('', '1 New St, Vancouver, BC')).toBe(
      '1 New St, Vancouver, BC',
    );
    expect(mergeMissingAddressComponents(null, '1 New St, Vancouver, BC')).toBe(
      '1 New St, Vancouver, BC',
    );
  });

  it('appends a missing country', () => {
    const merged = mergeMissingAddressComponents(
      '123 Main St, Vancouver, BC',
      '123 Main St, Vancouver, BC, Canada',
    );

    expect(merged).toBe('123 Main St, Vancouver, BC, Canada');
  });
});
