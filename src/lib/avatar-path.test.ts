/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  CONTACT_AVATARS_DIR,
  contactAvatarFileName,
  displayableAvatarUri,
  displayPhotoUri,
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

describe('displayPhotoUri', () => {
  const THUMB = 'data:image/jpeg;base64,AAAA';
  const ON_DISK = `${CONTACT_AVATARS_DIR}/contact_65E92BDF.png`;

  it('should prefer the inline thumbnail over the on-disk photo', () => {
    const chosen = displayPhotoUri(THUMB, ON_DISK);

    // The thumbnail is the only one of the two that survives a device sync.
    expect(chosen).toBe(THUMB);
  });

  it('should fall back to the on-disk photo when there is no thumbnail yet', () => {
    const fromNull = displayPhotoUri(null, ON_DISK);
    const fromUndefined = displayPhotoUri(undefined, ON_DISK);

    expect(fromNull).toBe(ON_DISK);
    expect(fromUndefined).toBe(ON_DISK);
  });

  it('should treat the "could not encode" marker as no thumbnail', () => {
    const chosen = displayPhotoUri('', ON_DISK);

    expect(chosen).toBe(ON_DISK);
  });

  it('should return nothing when the person has no photo at all, so initials show', () => {
    const fromNulls = displayPhotoUri(null, null);
    const fromBlanks = displayPhotoUri('  ', '  ');

    expect(fromNulls).toBeUndefined();
    expect(fromBlanks).toBeUndefined();
  });

  it('should still surface a thumbnail when the on-disk original is gone', () => {
    const chosen = displayPhotoUri(THUMB, null);

    expect(chosen).toBe(THUMB);
  });
});

describe('displayableAvatarUri', () => {
  const THUMB = 'data:image/jpeg;base64,AAAA';
  const FULL_DATA = 'data:image/jpeg;base64,BBBB';
  const ON_DISK = `${CONTACT_AVATARS_DIR}/contact_65E92BDF.png`;

  it('should prefer the inline thumbnail when it is loadable (native)', () => {
    // On native both columns are loadable; the sync-surviving thumb still wins.
    expect(displayableAvatarUri(THUMB, ON_DISK)).toBe(THUMB);
  });

  it('should return nothing when the person has no photo at all', () => {
    expect(displayableAvatarUri(null, null)).toBeUndefined();
    expect(displayableAvatarUri('  ', '  ')).toBeUndefined();
  });

  describe('on web / Mac desktop', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
      (Platform as { OS: string }).OS = 'web';
    });

    afterEach(() => {
      (Platform as { OS: string }).OS = originalOS;
    });

    it('should fall through an unloadable on-disk thumb to a loadable data: full', () => {
      // The exact miscounted-row shape once a thumb is a phone-only file ref: the
      // thumb can't load on web, but the full column carries an inline image that
      // can — so the card (and the "Has photo" sort) get the source that displays.
      const chosen = displayableAvatarUri(ON_DISK, FULL_DATA);

      expect(chosen).toBe(FULL_DATA);
      expect(resolveStoredPhotoUri(chosen)).toBe(FULL_DATA);
    });

    it('should surface a data: thumb directly when it is the loadable one', () => {
      expect(displayableAvatarUri(THUMB, ON_DISK)).toBe(THUMB);
    });

    it('should fall back to the raw thumb when NEITHER column is loadable here', () => {
      // Nothing renders on web, but returning the raw ref keeps native (where it
      // IS loadable) working and lets the loadability-keyed sort report no photo.
      const chosen = displayableAvatarUri(ON_DISK, 'blob:http://localhost/x');

      expect(chosen).toBe(ON_DISK);
      expect(resolveStoredPhotoUri(chosen)).toBeUndefined();
    });
  });
});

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

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(remote).toBe('https://cdn.example/a.png');
  });

  // A `blob:` object URL is session-scoped: any blob read back out of the synced
  // database is already revoked, so an <img> pointed at it just fails. Freshly
  // picked blobs are converted to `data:` before storage (see avatar-storage),
  // so dropping the STORED blob here only affects the never-loadable case.
  it('should drop a stored blob: url so the caller falls back to initials', () => {
    const blob = resolveStoredPhotoUri('blob:http://localhost/abc-123');

    expect(blob).toBeUndefined();
  });
});
