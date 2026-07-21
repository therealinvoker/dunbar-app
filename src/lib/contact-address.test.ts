/// <reference types="jest" />
import {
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
