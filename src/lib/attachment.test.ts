/// <reference types="jest" />
import {
  describeAttachmentDelivery,
  describeAttachmentSizeWarning,
  formatAttachmentSize,
  isOversizedForText,
  resolveAttachmentNaming,
  TEXT_ATTACHMENT_SIZE_WARNING_BYTES,
  toSmsAttachments,
} from './attachment';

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

  it('should report the image kind for a picked photo', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/pic.png' });

    expect(result.kind).toBe('image');
  });
});

describe('resolveAttachmentNaming for video', () => {
  it('should keep a quicktime pick consistent as mov and report the video kind', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/IMG_0002.MOV',
      mimeType: 'video/quicktime',
      fileName: 'IMG_0002.MOV',
      kind: 'video',
    });

    expect(result.mimeType).toBe('video/quicktime');
    expect(result.extension).toBe('mov');
    expect(result.filename).toBe('IMG_0002.mov');
    expect(result.kind).toBe('video');
  });

  it('should resolve an mp4 from the uri extension when the picker gives no mime type', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/clip.mp4', kind: 'video' });

    expect(result.mimeType).toBe('video/mp4');
    expect(result.extension).toBe('mp4');
    expect(result.kind).toBe('video');
  });

  it('should fall back to mp4 (never image/jpeg) for a type-less video pick', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/tmpfile', kind: 'video' });

    expect(result.mimeType).toBe('video/mp4');
    expect(result.filename).toBe('video.mp4');
  });

  it('should normalize a non-canonical video/mov spelling to quicktime', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/clip',
      mimeType: 'video/mov',
      kind: 'video',
    });

    expect(result.mimeType).toBe('video/quicktime');
    expect(result.extension).toBe('mov');
  });

  it('should trust a recognized video mime over an image kind hint', () => {
    // The kind hint only picks the FALLBACK — a real mime always wins, so an
    // Android provider reporting `type: null` can't mislabel the bytes.
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/clip.mp4',
      mimeType: 'video/mp4',
      kind: 'image',
    });

    expect(result.mimeType).toBe('video/mp4');
    expect(result.kind).toBe('video');
  });
});

describe('resolveAttachmentNaming for audio', () => {
  it('should keep an m4a pick consistent and report the audio kind', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/Memo.m4a',
      mimeType: 'audio/x-m4a',
      fileName: 'Memo.m4a',
      kind: 'audio',
    });

    expect(result.mimeType).toBe('audio/mp4');
    expect(result.extension).toBe('m4a');
    expect(result.filename).toBe('Memo.m4a');
    expect(result.kind).toBe('audio');
  });

  it('should resolve an mp3 from the uri extension when the picker gives no mime type', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/song.mp3', kind: 'audio' });

    expect(result.mimeType).toBe('audio/mpeg');
    expect(result.extension).toBe('mp3');
    expect(result.kind).toBe('audio');
  });

  it('should fall back to mp3 (never image/jpeg) for a type-less audio pick', () => {
    const result = resolveAttachmentNaming({ uri: 'file:///cache/tmpfile', kind: 'audio' });

    expect(result.mimeType).toBe('audio/mpeg');
    expect(result.filename).toBe('audio.mp3');
    expect(result.kind).toBe('audio');
  });

  it('should normalize a non-canonical audio/mp3 spelling to audio/mpeg', () => {
    const result = resolveAttachmentNaming({
      uri: 'file:///cache/clip',
      mimeType: 'audio/mp3',
      kind: 'audio',
    });

    expect(result.mimeType).toBe('audio/mpeg');
    expect(result.extension).toBe('mp3');
  });
});

describe('formatAttachmentSize', () => {
  it('should render bytes, kilobytes, and megabytes at readable precision', () => {
    const bytes = formatAttachmentSize(512);
    const kilobytes = formatAttachmentSize(850 * 1024);
    const megabytes = formatAttachmentSize(24.5 * 1024 * 1024);

    expect(bytes).toBe('512 B');
    expect(kilobytes).toBe('850 KB');
    expect(megabytes).toBe('24.5 MB');
  });

  it('should render nothing when the size is unknown', () => {
    const missing = formatAttachmentSize(undefined);
    const nulled = formatAttachmentSize(null);

    expect(missing).toBe('');
    expect(nulled).toBe('');
  });
});

describe('isOversizedForText', () => {
  it('should only flag files above the MMS warning threshold', () => {
    const small = isOversizedForText(TEXT_ATTACHMENT_SIZE_WARNING_BYTES);
    const large = isOversizedForText(TEXT_ATTACHMENT_SIZE_WARNING_BYTES + 1);
    const unknown = isOversizedForText(undefined);

    expect(small).toBe(false);
    expect(large).toBe(true);
    expect(unknown).toBe(false);
  });
});

describe('describeAttachmentDelivery', () => {
  it('should say nothing when there is no attachment', () => {
    const note = describeAttachmentDelivery('both', null, true);

    expect(note).toBeNull();
  });

  it('should confirm a video rides the text on a platform that attaches to SMS', () => {
    const note = describeAttachmentDelivery('text', 'video', true);

    expect(note).toBe('Each text carries the video.');
  });

  it('should admit the video will not be sent when the platform cannot attach to a text', () => {
    const note = describeAttachmentDelivery('text', 'video', false);

    expect(note).toBe(
      "Texts can't carry attachments on this device — the video won't be sent.",
    );
  });

  it('should flag that only Apple Mail carries the attachment on an email run', () => {
    const note = describeAttachmentDelivery('email', 'image', true);

    expect(note).toBe(
      'Each email carries the photo in Apple Mail (other mail apps open without it).',
    );
  });

  it('should narrow a mixed run down to the emailed people when texts cannot attach', () => {
    const note = describeAttachmentDelivery('both', 'video', false);

    expect(note).toBe(
      "Texts can't carry attachments on this device — only the emailed people get the video.",
    );
  });

  it('should cover both legs of a mixed run when texts can attach', () => {
    const note = describeAttachmentDelivery('both', 'video', true);

    expect(note).toBe(
      'Each text carries the video, and each email carries the video in Apple Mail (other mail apps open without it).',
    );
  });
});

describe('describeAttachmentDelivery for audio', () => {
  it('should admit audio only leaves iOS Messages on a text run', () => {
    const note = describeAttachmentDelivery('text', 'audio', true);

    expect(note).toBe('Audio only sends from iOS Messages — WhatsApp, Android, and desktop drop it.');
  });

  it('should say audio will not be sent when the platform cannot attach to a text', () => {
    const note = describeAttachmentDelivery('text', 'audio', false);

    expect(note).toBe("Texts can't carry audio on this device — the audio file won't be sent.");
  });

  it('should flag that only Apple Mail carries audio on an email run', () => {
    const note = describeAttachmentDelivery('email', 'audio', true);

    expect(note).toBe(
      'Audio rides only Apple Mail on iOS — other mail apps and desktop send without it.',
    );
  });

  it('should spell out every dropped surface for a mixed run', () => {
    const note = describeAttachmentDelivery('both', 'audio', true);

    expect(note).toBe(
      'Audio only sends from iOS Messages or Apple Mail — WhatsApp, other mail apps, Android, and desktop drop it.',
    );
  });

  it('should narrow a mixed run to Apple Mail when texts cannot attach', () => {
    const note = describeAttachmentDelivery('both', 'audio', false);

    expect(note).toBe(
      "Texts can't carry audio on this device — only Apple Mail on iOS sends the audio file.",
    );
  });
});

describe('describeAttachmentSizeWarning', () => {
  const large = TEXT_ATTACHMENT_SIZE_WARNING_BYTES * 2;

  it('should warn about MMS compression for a large file on a text run', () => {
    const warning = describeAttachmentSizeWarning(large, 'text', true);

    expect(warning).toBe(
      '10.0 MB is large for a text. iMessage handles it, but anyone on MMS may get a heavily compressed version — or no attachment at all.',
    );
  });

  it('should stay quiet on an email-only run, which has no MMS ceiling', () => {
    const warning = describeAttachmentSizeWarning(large, 'email', true);

    expect(warning).toBeNull();
  });

  it('should stay quiet when the platform never attaches to texts anyway', () => {
    const warning = describeAttachmentSizeWarning(large, 'both', false);

    expect(warning).toBeNull();
  });

  it('should stay quiet for a small file or an unknown size', () => {
    const small = describeAttachmentSizeWarning(200 * 1024, 'text', true);
    const unknown = describeAttachmentSizeWarning(undefined, 'text', true);

    expect(small).toBeNull();
    expect(unknown).toBeNull();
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
