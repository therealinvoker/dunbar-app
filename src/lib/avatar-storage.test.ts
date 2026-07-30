/// <reference types="jest" />
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import {
  CONTACT_AVATARS_DIR,
  extensionFromPhotoUri,
  isEphemeralContactPhotoUri,
  isPersistedContactPhotoUri,
  isRemoteContactPhotoUri,
  parseDataImageUri,
  persistContactPhoto,
  sanitizePersonId,
} from './avatar-storage';

// Fake the new expo-file-system API surface `persistContactPhoto` touches so the
// remote-download path can run without a native binding. Only the remote branch
// is exercised below, so `Directory.create` / `File.downloadFileAsync` is all we
// need — the constructed `File` uri stands in for the on-disk destination.
jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(base: { uri: string } | string, sub?: string) {
      const root = typeof base === 'string' ? base : base.uri;
      this.uri = sub ? `${root}/${sub}` : root;
    }
    create(): void {}
  }
  class File {
    static downloadFileAsync = jest.fn(async (_url: string, dest: { uri: string }) => ({
      uri: dest.uri,
    }));
    uri: string;
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}/${name}`;
    }
  }
  return { Directory, File, Paths: { document: 'file:///documents' } };
});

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

describe('isRemoteContactPhotoUri', () => {
  it('should detect http and https uris', () => {
    const http = isRemoteContactPhotoUri('http://cdn.example/a.png');
    const https = isRemoteContactPhotoUri('  https://cdn.example/a.png ');

    expect(http).toBe(true);
    expect(https).toBe(true);
  });

  it('should reject local, data, and empty uris', () => {
    const file = isRemoteContactPhotoUri('file:///Documents/contact-avatars/p1.png');
    const data = isRemoteContactPhotoUri('data:image/png;base64,QUJD');
    const empty = isRemoteContactPhotoUri(undefined);

    expect(file).toBe(false);
    expect(data).toBe(false);
    expect(empty).toBe(false);
  });
});

describe('persistContactPhoto (remote)', () => {
  beforeEach(() => {
    (File.downloadFileAsync as jest.Mock).mockClear();
    (File.downloadFileAsync as jest.Mock).mockResolvedValue({ uri: '' });
  });

  it('should download a remote photo into contact-avatars/ and return the relative reference', async () => {
    (File.downloadFileAsync as jest.Mock).mockImplementationOnce(
      async (_url: string, dest: { uri: string }) => ({ uri: dest.uri }),
    );

    const uri = await persistContactPhoto('https://cdn.example/a.png', 'p1');

    expect(uri).toBe(`${CONTACT_AVATARS_DIR}/p1.png`);
    expect(File.downloadFileAsync).toHaveBeenCalledTimes(1);
  });

  // An absolute path from an older build (or a row synced off another device)
  // must come back as the relative reference, never be re-persisted as-is.
  it('should reduce an already-persisted absolute uri to the relative reference', async () => {
    const uri = await persistContactPhoto(
      `file:///var/mobile/Containers/Data/Application/ABC/Documents/${CONTACT_AVATARS_DIR}/p1.png`,
      'p1',
    );

    expect(uri).toBe(`${CONTACT_AVATARS_DIR}/p1.png`);
    expect(File.downloadFileAsync).not.toHaveBeenCalled();
  });

  it('should return undefined when the remote download fails', async () => {
    (File.downloadFileAsync as jest.Mock).mockRejectedValueOnce(new Error('offline'));

    const uri = await persistContactPhoto('https://cdn.example/a.png', 'p2');

    expect(uri).toBeUndefined();
  });
});

describe('persistContactPhoto (web / Mac desktop app-view)', () => {
  const originalOS = Platform.OS;
  const originalFetch = (globalThis as { fetch?: unknown }).fetch;
  const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader;

  /**
   * Minimal FileReader stand-in: jsdom-less jest has no FileReader, so the web
   * blob→data: path needs one. `readAsDataURL` resolves to a fixed data: URI
   * (or errors) on the next microtask, mimicking the async browser API.
   */
  function installFileReader(result: string | null, shouldError = false): void {
    (globalThis as { FileReader?: unknown }).FileReader = class {
      result: string | null = null;
      onloadend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        queueMicrotask(() => {
          if (shouldError) {
            this.onerror?.();
            return;
          }
          this.result = result;
          this.onloadend?.();
        });
      }
    };
  }

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    (globalThis as { fetch?: unknown }).fetch = originalFetch;
    (globalThis as { FileReader?: unknown }).FileReader = originalFileReader;
  });

  it('should keep a data: image URI as-is on web (expo-file-system is a no-op stub there)', async () => {
    (Platform as { OS: string }).OS = 'web';
    const dataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAA';

    const uri = await persistContactPhoto(dataUri, 'p-web');

    expect(uri).toBe(dataUri);
  });

  it('should convert a blob: object URL to a self-contained data: URI on web', async () => {
    (Platform as { OS: string }).OS = 'web';
    const expected = 'data:image/png;base64,QUJD';
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
      blob: async () => ({ type: 'image/png' }),
    }));
    installFileReader(expected);

    const uri = await persistContactPhoto('blob:http://localhost/abc-123', 'p-web-blob');

    expect(uri).toBe(expected);
  });

  it('should convert a file:/http uri to a data: URI on web', async () => {
    (Platform as { OS: string }).OS = 'web';
    const expected = 'data:image/jpeg;base64,/9j/AAAA';
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
      blob: async () => ({ type: 'image/jpeg' }),
    }));
    installFileReader(expected);

    const uri = await persistContactPhoto('https://cdn.example/a.png', 'p-web-http');

    expect(uri).toBe(expected);
  });

  it('should return undefined on web when the blob is not an image', async () => {
    (Platform as { OS: string }).OS = 'web';
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
      blob: async () => ({ type: 'application/pdf' }),
    }));
    installFileReader('data:application/pdf;base64,QUJD');

    const uri = await persistContactPhoto('blob:http://localhost/not-an-image', 'p-web-pdf');

    expect(uri).toBeUndefined();
  });

  it('should return undefined on web when the fetch/conversion fails', async () => {
    (Platform as { OS: string }).OS = 'web';
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => {
      throw new Error('offline');
    });

    const uri = await persistContactPhoto('https://cdn.example/a.png', 'p-web-fail');

    expect(uri).toBeUndefined();
  });

  it('should return undefined on web when the runtime lacks fetch', async () => {
    (Platform as { OS: string }).OS = 'web';
    (globalThis as { fetch?: unknown }).fetch = undefined;

    const uri = await persistContactPhoto('blob:http://localhost/no-fetch', 'p-web-nofetch');

    expect(uri).toBeUndefined();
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
