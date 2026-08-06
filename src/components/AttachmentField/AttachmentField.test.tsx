/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { AttachmentAsset } from '@/lib/attachment';

import { AttachmentField } from './AttachmentField';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Only the filesystem copy is stubbed — the pure naming / delivery-note / size
// helpers stay real so the notes the field shows are the ones the library
// actually produces.
type Prepared = { uri: string; mimeType: string; filename: string; kind: string; size?: number };
let mockPrepared: Prepared = {
  uri: 'file:///prepared.jpg',
  mimeType: 'image/jpeg',
  filename: 'photo.jpg',
  kind: 'image',
};
const mockPrepare = jest.fn((_input: { uri: string }) => Promise.resolve(mockPrepared));
jest.mock('@/lib/attachment', () => ({
  ...jest.requireActual('@/lib/attachment'),
  prepareMediaAttachment: (input: { uri: string }) => mockPrepare(input),
}));

// Drive the library + document pickers without a native sheet.
let mockLibraryResult: Record<string, any> = { canceled: true };
const mockLaunchLibrary = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockLibraryResult),
);
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (options: Record<string, unknown>) => mockLaunchLibrary(options),
}));

let mockDocumentResult: Record<string, any> = { canceled: true };
const mockGetDocument = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockDocumentResult),
);
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (options: Record<string, unknown>) => mockGetDocument(options),
}));

function render(
  props: Partial<React.ComponentProps<typeof AttachmentField>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <AttachmentField
        value={props.value ?? null}
        onChange={props.onChange ?? jest.fn()}
        mode={props.mode ?? 'text'}
        label={props.label}
        smsAttachmentsSupported={props.smsAttachmentsSupported}
        allowAudio={props.allowAudio}
        note={props.note}
        style={props.style}
      />,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

const MB = 1024 * 1024;

const imageAsset = (over: Partial<AttachmentAsset> = {}): AttachmentAsset => ({
  uri: 'file:///docs/attachment-1.jpg',
  mimeType: 'image/jpeg',
  filename: 'photo.jpg',
  kind: 'image',
  displayName: 'IMG_0001.HEIC',
  ...over,
});

const videoAsset = (bytes: number): AttachmentAsset => ({
  uri: 'file:///docs/attachment-1.mov',
  mimeType: 'video/quicktime',
  filename: 'IMG_0002.mov',
  kind: 'video',
  size: bytes,
  displayName: 'IMG_0002.MOV',
});

const audioAsset = (over: Partial<AttachmentAsset> = {}): AttachmentAsset => ({
  uri: 'file:///docs/attachment-1.m4a',
  mimeType: 'audio/mp4',
  filename: 'Memo.m4a',
  kind: 'audio',
  displayName: 'Memo.m4a',
  ...over,
});

describe('AttachmentField pickers', () => {
  beforeEach(() => {
    mockLibraryResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = { uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg', kind: 'image' };
    jest.clearAllMocks();
  });

  it('should offer photos and videos from the one media control', async () => {
    const tree = render();

    const add = byLabel(tree, 'Add photo or video');
    await act(async () => {
      await add!.props.onPress();
    });

    expect(add).toBeDefined();
    expect(mockLaunchLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images', 'videos'] }),
    );
  });

  it('should hand a picked video back through onChange, previewed by name and size', async () => {
    const onChange = jest.fn();
    mockLibraryResult = {
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/IMG_0002.MOV',
          mimeType: 'video/quicktime',
          fileName: 'IMG_0002.MOV',
          type: 'video',
          fileSize: 2 * MB,
        },
      ],
    };
    mockPrepared = {
      uri: 'file:///docs/attachment-1.mov',
      mimeType: 'video/quicktime',
      filename: 'IMG_0002.mov',
      kind: 'video',
      size: 2 * MB,
    };

    const tree = render({ onChange });
    await act(async () => {
      await byLabel(tree, 'Add photo or video')!.props.onPress();
    });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ uri: 'file:///docs/attachment-1.mov', kind: 'video', size: 2 * MB }),
    );
  });

  it('should pick an existing audio file with the document picker on iOS', async () => {
    const onChange = jest.fn();
    mockDocumentResult = {
      canceled: false,
      assets: [{ uri: 'file:///cache/Memo.m4a', name: 'Memo.m4a', mimeType: 'audio/x-m4a', size: 900 * 1024 }],
    };
    mockPrepared = {
      uri: 'file:///docs/attachment-1.m4a',
      mimeType: 'audio/mp4',
      filename: 'Memo.m4a',
      kind: 'audio',
      size: 900 * 1024,
    };

    const tree = render({ onChange });
    await act(async () => {
      await byLabel(tree, 'Add audio file')!.props.onPress();
    });

    expect(mockGetDocument).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'audio/*', copyToCacheDirectory: true }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'audio', uri: 'file:///docs/attachment-1.m4a' }),
    );
  });
});

describe('AttachmentField audio gating', () => {
  it('should offer the audio control by default on iOS', () => {
    // jest-expo reports Platform.OS === 'ios', so the default surfaces audio.
    const tree = render();

    expect(byLabel(tree, 'Add audio file')).toBeDefined();
  });

  it('should hide the audio control when audio is not allowed', () => {
    const tree = render({ allowAudio: false });

    expect(byLabel(tree, 'Add photo or video')).toBeDefined();
    expect(byLabel(tree, 'Add audio file')).toBeUndefined();
  });

  it('should follow the platform default when allowAudio is omitted', () => {
    const original = Platform.OS;
    Platform.OS = 'android';
    const tree = render();

    expect(byLabel(tree, 'Add audio file')).toBeUndefined();

    Platform.OS = original;
  });
});

describe('AttachmentField preview', () => {
  it('should render an image thumbnail for a photo', () => {
    const tree = render({ value: imageAsset() });

    const preview = byLabel(tree, 'Photo attachment');

    expect(preview).toBeDefined();
    expect(text(tree)).toContain('IMG_0001.HEIC');
  });

  it('should render a video tile with the name and size', () => {
    const tree = render({ value: videoAsset(2 * MB) });

    const preview = byLabel(tree, 'Video attachment');
    const rendered = text(tree);

    expect(preview).toBeDefined();
    expect(rendered).toContain('IMG_0002.MOV');
    expect(rendered).toContain('2.0 MB');
  });

  it('should render an audio tile for a picked audio file', () => {
    const tree = render({ value: audioAsset() });

    const preview = byLabel(tree, 'Audio attachment');

    expect(preview).toBeDefined();
    expect(text(tree)).toContain('Memo.m4a');
  });

  it('should clear the attachment when the remove control is tapped', () => {
    const onChange = jest.fn();
    const tree = render({ value: imageAsset(), onChange });

    act(() => {
      byLabel(tree, 'Remove attachment')!.props.onPress();
    });

    expect(onChange).toHaveBeenCalledWith(null);
  });
});

describe('AttachmentField delivery notes', () => {
  it('should confirm a video rides the text on a text run', () => {
    const tree = render({ value: videoAsset(2 * MB), mode: 'text' });

    expect(text(tree)).toContain('Each text carries the video.');
  });

  it('should warn honestly that audio only leaves iOS Messages', () => {
    const tree = render({ value: audioAsset(), mode: 'text' });
    const rendered = text(tree);

    expect(rendered).toContain('Audio only sends from iOS Messages');
    expect(rendered).toContain('WhatsApp, Android, and desktop drop it');
  });

  it('should warn before a large text attachment may not survive MMS', () => {
    const tree = render({ value: videoAsset(12 * MB), mode: 'text' });

    expect(text(tree)).toContain('is large for a text');
  });

  it('should use an explicit note override in place of the computed note', () => {
    const tree = render({
      value: imageAsset(),
      mode: 'text',
      note: "WhatsApp sends your message only — the photo won't ride along.",
    });
    const rendered = text(tree);

    expect(rendered).toContain("won't ride along");
    expect(rendered).not.toContain('Each text carries the photo.');
  });

  it('should suppress the MMS size warning when texts cannot carry attachments', () => {
    const tree = render({ value: videoAsset(12 * MB), mode: 'text', smsAttachmentsSupported: false });

    expect(text(tree)).not.toContain('is large for a text');
  });
});
