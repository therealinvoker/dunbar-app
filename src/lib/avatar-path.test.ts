/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  CONTACT_AVATARS_DIR,
  contactAvatarFileName,
  isPersistedContactPhotoUri,
  resolveStoredPhotoUri,
  toStoredPhotoUri,
} from './avatar-path';

// Pin the document directory: the real one is an iOS container path whose UUID
// changes on reinstall — the very instability this module exists to absorb.
jest.mock('expo-file-system', () => ({ Paths: { document: { uri: 'file:///documents/' } } }));

/** A path exactly as older builds persisted it, container UUID and all. */
const LEGACY_ABSOLUTE =
  'file:///var/mobile/Containers/Data/Application/56100884-6059-4440-B7EB-08D903F24F48/Documents/contact-avatars/contact_65E92BDF.png';

describe('contactAvatarFileName', () => {
  it('should read the file name out of a legacy absolute container path', () => {
    const name = contactAvatarFileName(LEGACY_ABSOLUTE);

    expect(name).toBe('contact_65E92BDF.png');
  });

  it('should read the file name out of the relative stored reference', () => {
    const name = contactAvatarFileName(`${CONTACT_AVATARS_DIR}/contact_65E92BDF.png`);

    expect(name).toBe('contact_65E92BDF.png');
  });

  it('should return undefined for anything outside the avatars folder', () => {
    const cache = contactAvatarFileName('/var/mobile/Library/Caches/Contacts/thumb.png');
    const data = contactAvatarFileName('data:image/png;base64,QUJD');
    const empty = contactAvatarFileName('   ');

    expect(cache).toBeUndefined();
    expect(data).toBeUndefined();
    expect(empty).toBeUndefined();
  });
});

describe('isPersistedContactPhotoUri', () => {
  it('should accept both the absolute and the relative form', () => {
    const absolute = isPersistedContactPhotoUri(LEGACY_ABSOLUTE);
    const relative = isPersistedContactPhotoUri(`${CONTACT_AVATARS_DIR}/p1.png`);

    expect(absolute).toBe(true);
    expect(relative).toBe(true);
  });

  it('should reject cache paths and empty values', () => {
    const cache = isPersistedContactPhotoUri('/var/mobile/Library/Caches/Contacts/thumb.png');
    const empty = isPersistedContactPhotoUri(undefined);

    expect(cache).toBe(false);
    expect(empty).toBe(false);
  });
});

describe('toStoredPhotoUri', () => {
  it('should reduce an absolute container path to the relative reference', () => {
    const stored = toStoredPhotoUri(LEGACY_ABSOLUTE);

    expect(stored).toBe('contact-avatars/contact_65E92BDF.png');
  });

  it('should be idempotent for an already-relative reference', () => {
    const once = toStoredPhotoUri('contact-avatars/p1.png');
    const twice = toStoredPhotoUri(once);

    expect(once).toBe('contact-avatars/p1.png');
    expect(twice).toBe('contact-avatars/p1.png');
  });

  it('should leave sources that are not our avatar files untouched', () => {
    const data = toStoredPhotoUri('data:image/png;base64,QUJD');
    const remote = toStoredPhotoUri('https://cdn.example/a.png');
    const cache = toStoredPhotoUri(' /var/mobile/Library/Caches/Contacts/thumb.png ');

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(remote).toBe('https://cdn.example/a.png');
    expect(cache).toBe('/var/mobile/Library/Caches/Contacts/thumb.png');
  });

  it('should return undefined for an empty value', () => {
    const empty = toStoredPhotoUri('');
    const missing = toStoredPhotoUri(null);

    expect(empty).toBeUndefined();
    expect(missing).toBeUndefined();
  });
});

describe('resolveStoredPhotoUri (native)', () => {
  it('should resolve the relative reference against the current document directory', () => {
    const resolved = resolveStoredPhotoUri('contact-avatars/p1.png');

    expect(resolved).toBe('file:///documents/contact-avatars/p1.png');
  });

  it('should rebase a legacy absolute path onto the CURRENT container', () => {
    const resolved = resolveStoredPhotoUri(LEGACY_ABSOLUTE);

    expect(resolved).toBe('file:///documents/contact-avatars/contact_65E92BDF.png');
  });

  it('should pass through sources that are not our avatar files', () => {
    const data = resolveStoredPhotoUri('data:image/png;base64,QUJD');
    const remote = resolveStoredPhotoUri('https://cdn.example/a.png');
    const cache = resolveStoredPhotoUri('/var/mobile/Library/Caches/Contacts/thumb.png');

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(remote).toBe('https://cdn.example/a.png');
    expect(cache).toBe('/var/mobile/Library/Caches/Contacts/thumb.png');
  });

  it('should return undefined for an empty value', () => {
    const empty = resolveStoredPhotoUri(null);

    expect(empty).toBeUndefined();
  });
});

describe('resolveStoredPhotoUri (web / Mac desktop app-view)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    (Platform as { OS: string }).OS = 'web';
  });

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
  });

  // The device sync copies the SQLite database but NOT the avatar files, so
  // every on-disk reference in a synced row is unloadable here. Handing one to
  // an <img>/<Image> makes Electron log "Not allowed to load local resource"
  // once per contact; dropping it renders the initials avatar silently instead.
  it('should drop every on-disk reference so the caller falls back to initials', () => {
    const relative = resolveStoredPhotoUri('contact-avatars/p1.png');
    const absolute = resolveStoredPhotoUri(LEGACY_ABSOLUTE);
    const cache = resolveStoredPhotoUri('/var/mobile/Library/Caches/Contacts/thumb.png');

    expect(relative).toBeUndefined();
    expect(absolute).toBeUndefined();
    expect(cache).toBeUndefined();
  });

  it('should keep sources a browser can actually load', () => {
    const data = resolveStoredPhotoUri('data:image/png;base64,QUJD');
    const remote = resolveStoredPhotoUri('https://cdn.example/a.png');
    const blob = resolveStoredPhotoUri('blob:http://localhost/abc-123');

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(remote).toBe('https://cdn.example/a.png');
    expect(blob).toBe('blob:http://localhost/abc-123');
  });
});
