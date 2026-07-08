/// <reference types="jest" />
import type { ExistingContact } from 'expo-contacts/legacy';
import { createElement, useEffect } from 'react';
import { Keyboard } from 'react-native';
import { act, create } from 'react-test-renderer';

import { useContactPicker } from './use-contact-picker';

// Drive what the native picker resolves to. `mock`-prefixed names are allowed
// inside a jest.mock factory.
const mockPresent = jest.fn();
jest.mock('expo-contacts/legacy', () => ({
  presentContactPickerAsync: () => mockPresent(),
}));

// The hook imports the mapper from `@/lib/incoming-contact`, which pulls in the
// repository (which opens the SQLite db at load time — no native binding under
// Jest). Stub the db to the no-db path; the pure mapper needs no database.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

type PickContact = ReturnType<typeof useContactPicker>['pickContact'];

// A tiny host runs the hook and publishes `pickContact` from an effect (never
// during render — reassigning an outer variable in render is a lint error), so
// the test can invoke it after mount.
const box: { pick: PickContact | null } = { pick: null };
const Host = () => {
  const { pickContact } = useContactPicker();
  useEffect(() => {
    box.pick = pickContact;
  }, [pickContact]);
  return null;
};

const contact = (overrides: Partial<ExistingContact> = {}): ExistingContact =>
  ({ id: 'OS-1', contactType: 'person', name: '', ...overrides }) as ExistingContact;

const mount = async () => {
  await act(async () => {
    create(createElement(Host));
  });
};

describe('useContactPicker', () => {
  beforeEach(() => {
    box.pick = null;
    mockPresent.mockReset();
  });

  it('should map the chosen contact into an importable entry', async () => {
    mockPresent.mockResolvedValue(
      contact({
        id: 'OS-9',
        name: 'Jane Doe',
        phoneNumbers: [{ number: '5551234567', label: 'mobile' }],
        emails: [{ email: 'jane@example.com', label: 'home' }],
      }),
    );
    await mount();

    let result: Awaited<ReturnType<PickContact>> = null;
    await act(async () => {
      result = await box.pick!();
    });

    expect(result).toEqual({
      id: 'contact_OS-9',
      name: 'Jane Doe',
      phone: '5551234567',
      email: 'jane@example.com',
      photoUri: undefined,
      note: undefined,
    });
  });

  it('should return null when the user cancels the picker', async () => {
    mockPresent.mockResolvedValue(null);
    await mount();

    let result: Awaited<ReturnType<PickContact>> = null;
    await act(async () => {
      result = await box.pick!();
    });

    expect(result).toBeNull();
  });

  it('should return null (no throw) when the picker rejects', async () => {
    mockPresent.mockRejectedValue(new Error('picker unavailable'));
    await mount();

    let result: Awaited<ReturnType<PickContact>> = null;
    await act(async () => {
      result = await box.pick!();
    });

    expect(result).toBeNull();
  });

  it('should dismiss the keyboard before presenting the native picker', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    mockPresent.mockResolvedValue(null);
    await mount();

    await act(async () => {
      await box.pick!();
    });

    expect(dismiss).toHaveBeenCalled();
    expect(dismiss.mock.invocationCallOrder[0]).toBeLessThan(mockPresent.mock.invocationCallOrder[0]);

    dismiss.mockRestore();
  });
});
