/// <reference types="jest" />
import { fetchGoogleUserInfo, maybeAutofillDisplayNameFromGoogle } from './google-userinfo';

// Force the dormant auto-name flag ON so the guard logic can be exercised here.
// (In production this is `false`; see gmail.ts / roadmap.md.)
jest.mock('./gmail', () => ({ GOOGLE_PROFILE_AUTONAME_ENABLED: true }));

// Control the display-name store so the "only when empty" guard is assertable in
// isolation (avoids pulling in the real hook + its native/db imports).
const mockName = { value: '' };
const mockSetDisplayName = jest.fn((name: string) => {
  mockName.value = name.trim();
});
jest.mock('@/hooks/use-user-display-name', () => ({
  getUserDisplayName: () => mockName.value,
  setUserDisplayName: (name: string) => mockSetDisplayName(name),
}));

// Control the linked-contact id so the "no linked card" guard is assertable.
const mockContactId = { value: '' };
jest.mock('@/hooks/use-linked-contact', () => ({
  getUserContactId: () => mockContactId.value,
}));

const originalFetch = globalThis.fetch;

/** Stub the global fetch (fetchWithTimeout delegates to it) with one response. */
function mockFetchJson(body: unknown, ok = true): void {
  globalThis.fetch = (() =>
    Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response)) as typeof fetch;
}

function mockFetchReject(): void {
  globalThis.fetch = (() => Promise.reject(new Error('network'))) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  mockName.value = '';
  mockContactId.value = '';
  mockSetDisplayName.mockClear();
});

describe('fetchGoogleUserInfo', () => {
  it('should map the full name from a 200 response', async () => {
    mockFetchJson({ name: 'Ada Lovelace', email: 'ada@example.com' });

    const info = await fetchGoogleUserInfo('tok');

    expect(info).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' });
  });

  it('should send the access token as a bearer header', async () => {
    let seen: RequestInit | undefined;
    globalThis.fetch = ((_input: string, init?: RequestInit) => {
      seen = init;
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ name: 'A' }) } as Response);
    }) as typeof fetch;

    await fetchGoogleUserInfo('secret-token');

    const headers = seen?.headers as Record<string, string> | undefined;
    expect(headers?.Authorization).toBe('Bearer secret-token');
  });

  it('should fall back to given_name + family_name when name is absent', async () => {
    mockFetchJson({ given_name: 'Grace', family_name: 'Hopper' });

    const info = await fetchGoogleUserInfo('tok');

    expect(info?.name).toBe('Grace Hopper');
  });

  it('should fall back to given_name alone when family_name is absent', async () => {
    mockFetchJson({ given_name: 'Grace' });

    const info = await fetchGoogleUserInfo('tok');

    expect(info?.name).toBe('Grace');
  });

  it('should return null on a non-200 response', async () => {
    mockFetchJson({ name: 'Ignored' }, false);

    const info = await fetchGoogleUserInfo('tok');

    expect(info).toBeNull();
  });

  it('should return null on a network error', async () => {
    mockFetchReject();

    const info = await fetchGoogleUserInfo('tok');

    expect(info).toBeNull();
  });
});

describe('maybeAutofillDisplayNameFromGoogle', () => {
  it('should set the display name when it is empty and no card is linked', async () => {
    mockName.value = '';
    mockContactId.value = '';
    mockFetchJson({ name: 'Ada Lovelace' });

    await maybeAutofillDisplayNameFromGoogle('tok');

    expect(mockSetDisplayName).toHaveBeenCalledWith('Ada Lovelace');
  });

  it('should not overwrite a name the user already set', async () => {
    mockName.value = 'Existing Name';
    mockContactId.value = '';
    mockFetchJson({ name: 'Ada Lovelace' });

    await maybeAutofillDisplayNameFromGoogle('tok');

    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });

  it('should not set a name when a contact card is linked', async () => {
    mockName.value = '';
    mockContactId.value = 'contact-123';
    mockFetchJson({ name: 'Ada Lovelace' });

    await maybeAutofillDisplayNameFromGoogle('tok');

    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });

  it('should no-op (and not throw) when the userinfo fetch fails', async () => {
    mockName.value = '';
    mockContactId.value = '';
    mockFetchReject();

    await expect(maybeAutofillDisplayNameFromGoogle('tok')).resolves.toBeUndefined();
    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });

  it('should no-op when userinfo returns no usable name', async () => {
    mockName.value = '';
    mockContactId.value = '';
    mockFetchJson({ email: 'ada@example.com' });

    await maybeAutofillDisplayNameFromGoogle('tok');

    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });
});
