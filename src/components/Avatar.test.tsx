/// <reference types="jest" />
import { normalizePhotoUri } from './Avatar';

// Avatar now reads theme-aware tints via `use-theme`, which transitively pulls
// in the SQLite-backed circle registry; stub the db to the no-db path so this
// pure-helper test doesn't need a native binding. (`jest.mock` is hoisted above
// the imports by babel, so ordering here is cosmetic.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

describe('normalizePhotoUri', () => {
  it('should return undefined for an empty uri', () => {
    const normalized = normalizePhotoUri(undefined);

    expect(normalized).toBeUndefined();
  });

  it('should prefix a bare absolute path with file://', () => {
    const normalized = normalizePhotoUri(
      '/var/mobile/Containers/Data/Application/ABC/Library/Caches/Contacts/x.png',
    );

    expect(normalized).toBe(
      'file:///var/mobile/Containers/Data/Application/ABC/Library/Caches/Contacts/x.png',
    );
  });

  it('should leave already-schemed uris untouched', () => {
    const file = normalizePhotoUri('file:///Documents/contact-avatars/p1.png');
    const data = normalizePhotoUri('data:image/png;base64,QUJD');
    const https = normalizePhotoUri('https://cdn.example/a.png');

    expect(file).toBe('file:///Documents/contact-avatars/p1.png');
    expect(data).toBe('data:image/png;base64,QUJD');
    expect(https).toBe('https://cdn.example/a.png');
  });
});
