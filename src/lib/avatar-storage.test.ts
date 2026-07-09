/// <reference types="jest" />
import {
  CONTACT_AVATARS_DIR,
  extensionFromPhotoUri,
  isEphemeralContactPhotoUri,
  isPersistedContactPhotoUri,
  parseDataImageUri,
  sanitizePersonId,
} from './avatar-storage';

describe('sanitizePersonId', () => {
  it('should keep alphanumeric, dash, and underscore characters', () => {
    const safe = sanitizePersonId('contact-abc_123');

    expect(safe).toBe('contact-abc_123');
  });

  it('should strip unsafe characters', () => {
    const safe = sanitizePersonId('CNContact://foo bar!');

    expect(safe).toBe('CNContactfoobar');
  });

  it('should fall back to unknown when nothing usable remains', () => {
    const safe = sanitizePersonId('!!!');

    expect(safe).toBe('unknown');
  });
});

describe('isPersistedContactPhotoUri', () => {
  it('should detect uris under the contact-avatars document subfolder', () => {
    const persisted = isPersistedContactPhotoUri(
      `file:///var/mobile/Containers/Data/Application/ABC/Documents/${CONTACT_AVATARS_DIR}/p1.png`,
    );

    expect(persisted).toBe(true);
  });

  it('should reject cache and other paths', () => {
    const cache = isPersistedContactPhotoUri(
      '/var/mobile/.../Library/Caches/Contacts/x-CNContactThumbnailImageDataKey.png',
    );
    const empty = isPersistedContactPhotoUri('');

    expect(cache).toBe(false);
    expect(empty).toBe(false);
  });
});

describe('isEphemeralContactPhotoUri', () => {
  it('should detect iOS Caches paths', () => {
    const ephemeral = isEphemeralContactPhotoUri(
      'file:///var/mobile/.../Library/Caches/Contacts/id-CNContactThumbnailImageDataKey.png',
    );

    expect(ephemeral).toBe(true);
  });

  it('should detect the expo-contacts thumbnail filename marker', () => {
    const ephemeral = isEphemeralContactPhotoUri(
      '/tmp/Contacts/abc-CNContactThumbnailImageDataKey.png',
    );

    expect(ephemeral).toBe(true);
  });

  it('should treat non-persisted /Contacts/ paths as ephemeral', () => {
    const ephemeral = isEphemeralContactPhotoUri('/var/mobile/.../Contacts/thumb.png');

    expect(ephemeral).toBe(true);
  });

  it('should not flag persisted document-dir avatars', () => {
    const ephemeral = isEphemeralContactPhotoUri(
      `file:///Documents/${CONTACT_AVATARS_DIR}/person-1.png`,
    );

    expect(ephemeral).toBe(false);
  });

  it('should return false for empty or https uris', () => {
    const empty = isEphemeralContactPhotoUri(undefined);
    const https = isEphemeralContactPhotoUri('https://cdn.example/a.png');

    expect(empty).toBe(false);
    expect(https).toBe(false);
  });
});

describe('parseDataImageUri', () => {
  it('should parse a png data uri', () => {
    const parsed = parseDataImageUri('data:image/png;base64,QUJD');

    expect(parsed).toEqual({ mime: 'image/png', ext: 'png', base64: 'QUJD' });
  });

  it('should parse jpeg and map to jpg extension', () => {
    const parsed = parseDataImageUri('data:image/jpeg;base64,QUJD');

    expect(parsed).toEqual({ mime: 'image/jpeg', ext: 'jpg', base64: 'QUJD' });
  });

  it('should strip whitespace inside the base64 payload', () => {
    const parsed = parseDataImageUri('data:image/png;base64,QU JD\n');

    expect(parsed?.base64).toBe('QUJD');
  });

  it('should return undefined for non-image or malformed uris', () => {
    const text = parseDataImageUri('data:text/plain;base64,QUJD');
    const bare = parseDataImageUri('file:///x.png');
    const empty = parseDataImageUri('data:image/png;base64,');

    expect(text).toBeUndefined();
    expect(bare).toBeUndefined();
    expect(empty).toBeUndefined();
  });
});

describe('extensionFromPhotoUri', () => {
  it('should read a known extension from the path', () => {
    const ext = extensionFromPhotoUri('file:///cache/Contacts/x.png');

    expect(ext).toBe('png');
  });

  it('should normalize jpeg to jpg', () => {
    const ext = extensionFromPhotoUri('/tmp/photo.jpeg');

    expect(ext).toBe('jpg');
  });

  it('should default to png when no extension is present', () => {
    const ext = extensionFromPhotoUri('/tmp/Contacts/thumb');

    expect(ext).toBe('png');
  });
});
