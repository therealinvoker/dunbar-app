import { parseDsn } from './config';

describe('parseDsn', () => {
  it('validates a hosted Sentry DSN and normalizes it for the SDK', () => {
    expect(parseDsn('https://abc123@o4507.ingest.sentry.io/4509')).toEqual({
      href: 'https://abc123@o4507.ingest.sentry.io/4509',
      publicKey: 'abc123',
      projectId: '4509',
    });
  });

  it('tolerates the legacy secret half of a DSN without ever carrying it forward', () => {
    const parsed = parseDsn('https://public:secret@sentry.example.com/12');
    expect(parsed?.publicKey).toBe('public');
    // Rebuilt without the secret — this is what reaches `Sentry.init`.
    expect(parsed?.href).toBe('https://public@sentry.example.com/12');
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it('supports a self-hosted install mounted under a path prefix', () => {
    expect(parseDsn('https://key@glitchtip.example.org/sentry/7')?.href).toBe(
      'https://key@glitchtip.example.org/sentry/7',
    );
  });

  it('supports plain http for a self-hosted install', () => {
    expect(parseDsn('http://key@localhost:9000/3')?.href).toBe('http://key@localhost:9000/3');
  });

  it('returns null for anything malformed rather than throwing', () => {
    for (const bad of [
      '',
      '   ',
      'not-a-dsn',
      'https://sentry.io/123',
      'https://key@sentry.io/',
      'https://key@sentry.io/not-numeric',
      'ftp://key@sentry.io/1',
    ]) {
      expect(parseDsn(bad)).toBeNull();
    }
    expect(parseDsn(undefined as unknown as string)).toBeNull();
    expect(parseDsn(null as unknown as string)).toBeNull();
  });

  it('is dormant for the empty DSN the repository ships with', () => {
    expect(parseDsn('')).toBeNull();
  });
});
