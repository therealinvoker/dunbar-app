/// <reference types="jest" />
import { resolveAttachmentNaming } from './attachment';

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
