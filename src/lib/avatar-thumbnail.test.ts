import {
  encodeAvatarThumbnail,
  isThumbnailEncoderAvailable,
  resetThumbnailEncoderCache,
  THUMBNAIL_JPEG_COMPRESS,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_MAX_EDGE_PX,
} from './avatar-thumbnail';

// The encoder is gated on a NATIVE module, so both halves are mocked: the probe
// (`requireOptionalNativeModule`) decides whether this build can encode at all —
// which is the OTA-safety contract — and the manipulator itself stands in for
// the native image pipeline.
const mockRequireOptionalNativeModule = jest.fn();
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (name: string) => mockRequireOptionalNativeModule(name),
}));

const mockSaveAsync = jest.fn();
const mockResize = jest.fn();
const mockManipulate = jest.fn();
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: (uri: string) => mockManipulate(uri) },
  SaveFormat: { JPEG: 'jpeg' },
}));

const mockDelete = jest.fn();
jest.mock('expo-file-system', () => ({
  File: function MockFile(this: { delete: () => void }, path: string) {
    this.delete = () => mockDelete(path);
  },
}));

/** Point the mocked pipeline at a base64 payload of `bytes` characters. */
function givenEncoderProduces(base64: string): void {
  mockSaveAsync.mockResolvedValue({ uri: 'file:///cache/tmp.jpg', base64 });
  mockResize.mockReturnValue({ renderAsync: () => Promise.resolve({ saveAsync: mockSaveAsync }) });
  mockManipulate.mockReturnValue({ resize: (size: unknown) => mockResize(size) });
}

describe('isThumbnailEncoderAvailable', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetThumbnailEncoderCache();
  });

  it('should report unavailable when the native module is missing from this binary', () => {
    mockRequireOptionalNativeModule.mockReturnValue(null);

    const available = isThumbnailEncoderAvailable();

    expect(available).toBe(false);
  });

  it('should report available when the native module is present', () => {
    mockRequireOptionalNativeModule.mockReturnValue({});

    const available = isThumbnailEncoderAvailable();

    expect(available).toBe(true);
  });

  it('should probe the native registry rather than importing the package eagerly', () => {
    mockRequireOptionalNativeModule.mockReturnValue(null);

    isThumbnailEncoderAvailable();

    // The whole OTA-safety argument rests on this: an older binary running a
    // newer JS bundle must never evaluate the package, because doing so throws.
    expect(mockRequireOptionalNativeModule).toHaveBeenCalledWith('ExpoImageManipulator');
    expect(mockManipulate).not.toHaveBeenCalled();
  });
});

describe('encodeAvatarThumbnail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetThumbnailEncoderCache();
    mockRequireOptionalNativeModule.mockReturnValue({});
    givenEncoderProduces('QUJD');
  });

  it('should return a jpeg data uri for an on-device photo', async () => {
    const thumb = await encodeAvatarThumbnail('file:///docs/contact-avatars/a.png');

    expect(thumb).toBe('data:image/jpeg;base64,QUJD');
  });

  it('should downscale to the thumbnail edge and encode as jpeg', async () => {
    await encodeAvatarThumbnail('file:///docs/contact-avatars/a.png');

    const resizeArg = mockResize.mock.calls[0][0];
    const saveArg = mockSaveAsync.mock.calls[0][0];

    // Only the width is pinned — passing both dimensions would stretch a
    // non-square photo instead of preserving its aspect ratio.
    expect(resizeArg).toEqual({ width: THUMBNAIL_MAX_EDGE_PX });
    expect(saveArg).toEqual({ format: 'jpeg', compress: THUMBNAIL_JPEG_COMPRESS, base64: true });
  });

  it('should delete the temp file the encoder leaves in the cache directory', async () => {
    await encodeAvatarThumbnail('file:///docs/contact-avatars/a.png');

    expect(mockDelete).toHaveBeenCalledWith('file:///cache/tmp.jpg');
  });

  it('should return nothing when this build cannot encode', async () => {
    mockRequireOptionalNativeModule.mockReturnValue(null);
    resetThumbnailEncoderCache();

    const thumb = await encodeAvatarThumbnail('file:///docs/contact-avatars/a.png');

    expect(thumb).toBeUndefined();
    expect(mockManipulate).not.toHaveBeenCalled();
  });

  it('should return nothing for a blank source', async () => {
    const thumb = await encodeAvatarThumbnail('   ');

    expect(thumb).toBeUndefined();
  });

  it('should swallow an encoder failure so one bad photo never breaks a batch', async () => {
    mockManipulate.mockImplementation(() => {
      throw new Error('cannot decode');
    });

    const thumb = await encodeAvatarThumbnail('file:///docs/contact-avatars/corrupt.png');

    expect(thumb).toBeUndefined();
  });

  it('should return nothing when the encoder produced no base64 payload', async () => {
    mockSaveAsync.mockResolvedValue({ uri: 'file:///cache/tmp.jpg' });

    const thumb = await encodeAvatarThumbnail('file:///docs/contact-avatars/a.png');

    expect(thumb).toBeUndefined();
  });

  it('should discard a result too large to belong in a synced database', async () => {
    givenEncoderProduces('A'.repeat(THUMBNAIL_MAX_BYTES + 1));

    const thumb = await encodeAvatarThumbnail('file:///docs/contact-avatars/huge.png');

    expect(thumb).toBeUndefined();
  });
});
