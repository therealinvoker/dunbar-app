/// <reference types="jest" />
import { linkedinAuthOpen, linkedinGeoSearch } from './linkedin-geo-bridge';

let mockIsDesktop = true;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktop,
}));

type LinkedinWindow = typeof globalThis & {
  __dunbarLinkedinAuthOpen?: unknown;
  __dunbarLinkedinGeoSearch?: unknown;
};

const w = globalThis as LinkedinWindow;

beforeEach(() => {
  mockIsDesktop = true;
  delete w.__dunbarLinkedinAuthOpen;
  delete w.__dunbarLinkedinGeoSearch;
});

describe('linkedinAuthOpen', () => {
  it('should return the desktop auth result when the channel resolves', async () => {
    w.__dunbarLinkedinAuthOpen = jest.fn().mockResolvedValue({ ok: true, authenticated: true });

    const result = await linkedinAuthOpen();

    expect(result).toEqual({ ok: true, authenticated: true });
  });

  it('should no-op to { ok:false } off-desktop', async () => {
    mockIsDesktop = false;
    w.__dunbarLinkedinAuthOpen = jest.fn().mockResolvedValue({ ok: true, authenticated: true });

    const result = await linkedinAuthOpen();

    expect(result).toEqual({ ok: false });
    expect(w.__dunbarLinkedinAuthOpen).not.toHaveBeenCalled();
  });

  it('should swallow a thrown channel and return { ok:false }', async () => {
    w.__dunbarLinkedinAuthOpen = jest.fn().mockRejectedValue(new Error('boom'));

    const result = await linkedinAuthOpen();

    expect(result).toEqual({ ok: false });
  });
});

describe('linkedinGeoSearch', () => {
  it('should return an ok result carrying the desktop summary', async () => {
    const summary = {
      searched: 'Vancouver',
      geoUrn: 'urn:li:geo:123',
      resolvedVia: 'typeahead',
      scraped: 40,
      matched: 12,
      enriched: 9,
      skipped: 3,
      plan: 'pro',
    };
    w.__dunbarLinkedinGeoSearch = jest.fn().mockResolvedValue(summary);

    const result = await linkedinGeoSearch('Vancouver');

    expect(result).toMatchObject({ ok: true, searched: 'Vancouver', enriched: 9, matched: 12 });
  });

  it('should pass the trimmed place name to the desktop channel', async () => {
    const channel = jest.fn().mockResolvedValue({ searched: 'Vancouver', enriched: 0 });
    w.__dunbarLinkedinGeoSearch = channel;

    await linkedinGeoSearch('  Vancouver  ');

    expect(channel).toHaveBeenCalledWith('Vancouver');
  });

  it('should treat an { error } payload as a failure without throwing', async () => {
    w.__dunbarLinkedinGeoSearch = jest.fn().mockResolvedValue({ error: 'rate limited' });

    const result = await linkedinGeoSearch('Vancouver');

    expect(result).toEqual({
      ok: false,
      searched: 'Vancouver',
      error: 'rate limited',
      needsAuth: undefined,
      canceled: undefined,
    });
  });

  it('should surface needsAuth on the ok summary so the caller can prompt sign-in', async () => {
    w.__dunbarLinkedinGeoSearch = jest
      .fn()
      .mockResolvedValue({ searched: 'Vancouver', needsAuth: true });

    const result = await linkedinGeoSearch('Vancouver');

    expect(result).toMatchObject({ ok: true, needsAuth: true });
  });

  it('should fail closed off-desktop', async () => {
    mockIsDesktop = false;
    w.__dunbarLinkedinGeoSearch = jest.fn();

    const result = await linkedinGeoSearch('Vancouver');

    expect(result).toMatchObject({ ok: false, searched: 'Vancouver' });
    expect(w.__dunbarLinkedinGeoSearch).not.toHaveBeenCalled();
  });

  it('should fail on a blank place name', async () => {
    w.__dunbarLinkedinGeoSearch = jest.fn();

    const result = await linkedinGeoSearch('   ');

    expect(result).toMatchObject({ ok: false, searched: '' });
    expect(w.__dunbarLinkedinGeoSearch).not.toHaveBeenCalled();
  });

  it('should swallow a thrown channel and return an error result', async () => {
    w.__dunbarLinkedinGeoSearch = jest.fn().mockRejectedValue(new Error('network down'));

    const result = await linkedinGeoSearch('Vancouver');

    expect(result).toEqual({ ok: false, searched: 'Vancouver', error: 'network down' });
  });
});
