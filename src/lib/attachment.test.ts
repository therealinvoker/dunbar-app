/// <reference types="jest" />
import { resolveAttachmentNaming, toSmsAttachments } from './attachment';

describe('resolveAttachmentNaming', () => {
  it('should trust a recognized picker mime type and derive a matching extension', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/IMG_0001.HEIC',
      mimeType: 'image/jpeg',
      fileName: 'IMG_0001.HEIC',
    });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.extension).toBe('jpg');
    expect(result.filename).toBe('IMG_0001.jpg');
  });

  it('should keep the mime and extension consistent for a png', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/pic.png',
      mimeType: 'image/png',
      fileName: 'pic.png',
    });

    expect(result.mimeType).toBe('image/png');
    expect(result.extension).toBe('png');
    expect(result.filename).toBe('pic.png');
  });

  it('should fall back to the uri extension when no mime type is given', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/abc123.png',
      fileName: null,
    });

    expect(result.mimeType).toBe('image/png');
    expect(result.extension).toBe('png');
    expect(result.filename).toBe('photo.png');
  });

  it('should fall back to the filename extension when the uri has none', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/tmpfile',
      fileName: 'holiday.webp',
    });

    expect(result.mimeType).toBe('image/webp');
    expect(result.extension).toBe('webp');
    expect(result.filename).toBe('holiday.webp');
  });

  it('should default to jpeg when nothing indicates a type', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/tmpfile' });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.extension).toBe('jpg');
    expect(result.filename).toBe('photo.jpg');
  });

  it('should normalize non-canonical mime spellings like image/jpg', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/pic.jpg',
      mimeType: 'image/jpg',
      fileName: 'pic.jpg',
    });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.extension).toBe('jpg');
  });

  it('should ignore a query string when reading the uri extension', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/pic.png?v=2' });

    expect(result.mimeType).toBe('image/png');
    expect(result.extension).toBe('png');
  });

  it('should sanitize an unsafe filename down to a safe base name', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/x.jpg',
      mimeType: 'image/jpeg',
      fileName: 'my photo (final)!.jpg',
    });

    expect(result.filename).toBe('myphotofinal.jpg');
  });

  it('should use "photo" as the base name when the filename has no usable characters', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/x.jpg',
      mimeType: 'image/jpeg',
      fileName: '!!!.jpg',
    });

    expect(result.filename).toBe('photo.jpg');
  });
});

describe('toSmsAttachments', () => {
  it('should return undefined when there is no image', () => {
    const noImage = toSmsAttachments(null);
    const undefImage = toSmsAttachments(undefined);

    expect(noImage).toBeUndefined();
    expect(undefImage).toBeUndefined();
  });

  it('should wrap a prepared image into the expo-sms attachments option', () => {
    const option = toSmsAttachments({
      uri: 'file:///docs/attachment-1.jpg',
      mimeType: 'image/jpeg',
      filename: 'photo.jpg',
    });

    expect(option).toEqual({
      attachments: [{ uri: 'file:///docs/attachment-1.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg' }],
    });
  });

  it('should keep only the uri, mimeType, and filename, dropping display-only fields', () => {
    // The compose sheet's PhotoAsset carries a display-only `displayName`; a
    // structurally-wider value is accepted, but the extra field must not reach
    // the composer.
    const photo = {
      uri: 'file:///docs/attachment-2.png',
      mimeType: 'image/png',
      filename: 'photo.png',
      displayName: 'My Holiday Pic.png',
    };

    const option = toSmsAttachments(photo);

    expect(option?.attachments[0]).toEqual({
      uri: 'file:///docs/attachment-2.png',
      mimeType: 'image/png',
      filename: 'photo.png',
    });
  });
});
