/// <reference types="jest" />
import type { ShareIntent } from 'expo-share-intent';

import { extractSharePayload, firstParam, hasSharePayload, shareBodyText } from './share-intent';

/** A minimal ShareIntent skeleton; each test overrides only the relevant keys. */
const baseIntent: ShareIntent = { files: null, text: null, webUrl: null, type: null };

describe('extractSharePayload', () => {
  it('should extract the first shared image file uri', () => {
    const intent: ShareIntent = {
      ...baseIntent,
      type: 'media',
      files: [
        {
          path: 'file:///shared/photo.jpg',
          mimeType: 'image/jpeg',
          fileName: 'photo.jpg',
          size: 1,
          width: 10,
          height: 10,
          duration: null,
        },
      ],
    };

    const payload = extractSharePayload(intent);

    expect(payload.imageUri).toBe('file:///shared/photo.jpg');
  });

  it('should ignore a non-image file share', () => {
    const intent: ShareIntent = {
      ...baseIntent,
      type: 'file',
      files: [
        {
          path: 'file:///shared/report.pdf',
          mimeType: 'application/pdf',
          fileName: 'report.pdf',
          size: 1,
          width: null,
          height: null,
          duration: null,
        },
      ],
    };

    const payload = extractSharePayload(intent);

    expect(payload.imageUri).toBeUndefined();
  });

  it('should extract trimmed text and web url', () => {
    const intent: ShareIntent = {
      ...baseIntent,
      type: 'weburl',
      text: '  Look at this  ',
      webUrl: '  https://example.com  ',
    };

    const payload = extractSharePayload(intent);

    expect(payload.text).toBe('Look at this');
    expect(payload.webUrl).toBe('https://example.com');
  });
});

describe('hasSharePayload', () => {
  it('should be true when any field is present', () => {
    const withText = hasSharePayload({ text: 'hi' });
    const withImage = hasSharePayload({ imageUri: 'file:///a.jpg' });

    expect(withText).toBe(true);
    expect(withImage).toBe(true);
  });

  it('should be false for an empty payload', () => {
    const empty = hasSharePayload({});

    expect(empty).toBe(false);
  });
});

describe('shareBodyText', () => {
  it('should prefer the shared text over the bare url', () => {
    const body = shareBodyText({ text: 'Read this: https://x.com', webUrl: 'https://x.com' });

    expect(body).toBe('Read this: https://x.com');
  });

  it('should fall back to the web url when there is no text', () => {
    const body = shareBodyText({ webUrl: 'https://x.com' });

    expect(body).toBe('https://x.com');
  });

  it('should be empty when neither is present', () => {
    const body = shareBodyText({});

    expect(body).toBe('');
  });
});

describe('firstParam', () => {
  it('should return a plain string param unchanged', () => {
    const value = firstParam('inner');

    expect(value).toBe('inner');
  });

  it('should return the first entry of an array param', () => {
    const value = firstParam(['inner', 'close']);

    expect(value).toBe('inner');
  });

  it('should return undefined for undefined or empty values', () => {
    const missing = firstParam(undefined);
    const blank = firstParam('');

    expect(missing).toBeUndefined();
    expect(blank).toBeUndefined();
  });
});
