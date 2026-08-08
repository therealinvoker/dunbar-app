/// <reference types="jest" />
import { Alert } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';
import type { PooledContribution } from '@/hooks/use-shared-circle-rosters';
import { addTouchpoint } from '@/data/repository';

import MessageCircle from './message-circle';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route params (circle/shared + optional shared body/image) without
// a router root. `mock`-prefixed names are allowed inside a jest.mock factory.
let mockParams: {
  circle?: string;
  group?: string;
  shared?: string;
  label?: string;
  body?: string;
  imageUri?: string;
} = { circle: 'inner' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// The pooled roster hook backing the SHARED-circle broadcast path. Default empty
// so the circle/group tests are unaffected; the shared tests set a roster.
let mockRosters: Record<string, PooledContribution[]> = {};
jest.mock('@/hooks/use-shared-circle-rosters', () => ({
  useSharedCircleRosters: () => mockRosters,
}));

// Only the filesystem copy is stubbed (no native fs under Jest) — the pure
// naming / delivery-note / size helpers stay real so the notes the screen shows
// are the ones the library actually produces.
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

// Drive the library picker's result without a native sheet.
let mockPickerResult: Record<string, any> = { canceled: true };
const mockLaunchLibrary = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockPickerResult),
);
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (options: Record<string, unknown>) => mockLaunchLibrary(options),
}));

// Drive the audio document picker (iOS-only affordance) without a native sheet.
let mockDocumentResult: Record<string, any> = { canceled: true };
const mockGetDocument = jest.fn((_options: Record<string, unknown>) =>
  Promise.resolve(mockDocumentResult),
);
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (options: Record<string, unknown>) => mockGetDocument(options),
}));

// The composer lists a circle's members; the pool is empty by default so the
// render stays focused on the compose controls, and the send tests fill it in.
let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => mockPeople }));
jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

// The two transports, captured so a test can assert exactly what each one was
// handed for the picked attachment.
const mockSendSMS = jest.fn(
  (_recipients: string[], _body: string, _options?: Record<string, unknown>) =>
    Promise.resolve({ result: 'sent' as const }),
);
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => Promise.resolve(true),
  sendSMSAsync: (recipients: string[], body: string, options?: Record<string, unknown>) =>
    mockSendSMS(recipients, body, options),
}));

const mockComposeEmail = jest.fn((_params: Record<string, unknown>) =>
  Promise.resolve({ outcome: 'sent' as const, client: 'apple' as const }),
);
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({
    composeEmail: (params: Record<string, unknown>) => mockComposeEmail(params),
    picker: null,
  }),
}));

// Keep the rest of the repository real (the theme hook reads settings through
// it); only the touchpoint write is stubbed out of the send loop.
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  addTouchpoint: jest.fn(() => Promise.resolve()),
}));

// Capture the starter picker's props so the test can drive a selection without
// rendering the real, theme-backed sheet.
const mockStarterPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/ConversationStarterPicker', () => ({
  ConversationStarterPicker: (props: Record<string, any>) => {
    mockStarterPicker.props = props;
    return null;
  },
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <MessageCircle />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

const messageInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.placeholder === 'Hi {firstname}, thinking of you…');

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const person = (over: Partial<Person> = {}): Person => ({
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: 'jane@example.com',
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
  ...over,
});

const MB = 1024 * 1024;

const videoAsset = (bytes: number) => ({
  uri: 'file:///cache/IMG_0002.MOV',
  mimeType: 'video/quicktime',
  fileName: 'IMG_0002.MOV',
  type: 'video',
  fileSize: bytes,
});

const preparedVideo = (bytes: number): Prepared => ({
  uri: 'file:///docs/attachment-1.mov',
  mimeType: 'video/quicktime',
  filename: 'IMG_0002.mov',
  kind: 'video',
  size: bytes,
});

/** Comfortably under the MMS warning threshold, so a run never stops to confirm. */
const VIDEO_ASSET = videoAsset(2 * MB);
const PREPARED_VIDEO = preparedVideo(2 * MB);

/** Over the threshold — every send is gated on the large-attachment dialog. */
const BIG_VIDEO_ASSET = videoAsset(12 * MB);
const BIG_PREPARED_VIDEO = preparedVideo(12 * MB);

/** Pick `asset` through the "Add photo or video" control and settle the copy. */
const attach = async (
  tree: TestRenderer.ReactTestRenderer,
  asset: Record<string, unknown>,
  prepared: Prepared,
) => {
  mockPickerResult = { canceled: false, assets: [asset] };
  mockPrepared = prepared;
  await act(async () => {
    await byLabel(tree, 'Add photo or video')!.props.onPress();
  });
};

/** Type a body and run the send cycle to completion. */
const send = async (tree: TestRenderer.ReactTestRenderer, body: string) => {
  act(() => {
    messageInput(tree).props.onChangeText(body);
  });
  await act(async () => {
    await byLabel(tree, 'Preview messages')!.props.onPress();
  });
};

/**
 * Start a run without waiting for it to finish — for the case where the run is
 * parked on an unanswered confirmation dialog and awaiting it would never
 * resolve.
 */
const startWithoutWaiting = async (tree: TestRenderer.ReactTestRenderer, body: string) => {
  act(() => {
    messageInput(tree).props.onChangeText(body);
  });
  await act(async () => {
    void byLabel(tree, 'Preview messages')!.props.onPress();
  });
};

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('MessageCircle conversation starter', () => {
  beforeEach(() => {
    mockParams = { circle: 'inner' };
    mockPeople = [];
    mockStarterPicker.props = null;
    mockPrepare.mockClear();
  });

  it('should open the starter picker when the Starter chip is tapped', () => {
    const tree = render();

    expect(mockStarterPicker.props?.visible).toBe(false);

    const chip = byLabel(tree, 'Pick a conversation starter');
    act(() => {
      chip!.props.onPress();
    });

    expect(mockStarterPicker.props?.visible).toBe(true);
  });

  it('should populate the message body with the raw starter template (token intact)', () => {
    const tree = render();

    const template = 'Hey {firstname}, thinking of you…';
    act(() => {
      mockStarterPicker.props?.onSelect(template);
    });

    const input = messageInput(tree);

    expect(input.props.value).toBe(template);
    expect(mockStarterPicker.props?.visible).toBe(false);
  });

  it('should append the starter to an existing draft rather than clobber it', () => {
    const tree = render();

    const input = messageInput(tree);
    act(() => {
      input.props.onChangeText('Already typing');
    });
    act(() => {
      mockStarterPicker.props?.onSelect('Long time no talk…');
    });

    const updated = messageInput(tree);

    expect(updated.props.value).toBe('Already typing\n\nLong time no talk…');
  });
});

describe('MessageCircle shared-content prefill', () => {
  beforeEach(() => {
    mockParams = { circle: 'inner' };
    mockPeople = [];
    mockStarterPicker.props = null;
    mockPrepare.mockClear();
  });

  it('should seed the message body from a shared body param', () => {
    mockParams = { circle: 'inner', body: 'Read this: https://example.com' };

    const tree = render();
    const input = messageInput(tree);

    expect(input.props.value).toBe('Read this: https://example.com');
  });

  it('should attach a shared image as the compose attachment', async () => {
    mockParams = { circle: 'inner', imageUri: 'file:///shared.jpg' };

    const tree = render();
    await flush();

    const remove = byLabel(tree, 'Remove attachment');

    expect(mockPrepare).toHaveBeenCalledWith({ uri: 'file:///shared.jpg', kind: 'image' });
    expect(remove).toBeDefined();
  });

  it('should be unchanged (empty body, nothing attached) when opened without shared params', async () => {
    const tree = render();
    await flush();

    const input = messageInput(tree);
    const remove = byLabel(tree, 'Remove attachment');

    expect(input.props.value).toBe('');
    expect(remove).toBeUndefined();
    expect(mockPrepare).not.toHaveBeenCalled();
  });
});

describe('MessageCircle video attachment', () => {
  beforeEach(() => {
    mockParams = { circle: 'inner' };
    mockPeople = [person()];
    mockPickerResult = { canceled: true };
    mockPrepared = {
      uri: 'file:///prepared.jpg',
      mimeType: 'image/jpeg',
      filename: 'photo.jpg',
      kind: 'image',
    };
    jest.clearAllMocks();
  });

  it('should offer photos and videos from the one attachment control', async () => {
    const tree = render();
    await flush();

    const add = byLabel(tree, 'Add photo or video');
    await act(async () => {
      await add!.props.onPress();
    });

    expect(add).toBeDefined();
    expect(mockLaunchLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images', 'videos'] }),
    );
  });

  it('should set the attachment to the picked video, previewed by name and size', async () => {
    const tree = render();
    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    const preview = byLabel(tree, 'Video attachment');
    const rendered = text(tree);

    expect(preview).toBeDefined();
    expect(rendered).toContain('IMG_0002.MOV');
    expect(rendered).toContain('2.0 MB');
  });

  it('should hand the video to the email composer as an attachment', async () => {
    const tree = render();
    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    act(() => {
      byLabel(tree, 'Send by Email')!.props.onPress();
    });
    await send(tree, 'Hi {firstname}, watch this.');

    expect(mockComposeEmail).toHaveBeenCalledWith({
      to: 'jane@example.com',
      subject: undefined,
      body: 'Hi Jane, watch this.',
      attachments: ['file:///docs/attachment-1.mov'],
    });
  });

  it('should hand the video to the SMS composer with its quicktime mime type', async () => {
    // iOS resolves the mime we pass to a UTI and rejects the send if it can't,
    // so the text leg only genuinely carries video while these agree.
    const tree = render();
    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    await send(tree, 'Hi {firstname}, watch this.');

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Hi Jane, watch this.', {
      attachments: [
        {
          uri: 'file:///docs/attachment-1.mov',
          mimeType: 'video/quicktime',
          filename: 'IMG_0002.mov',
        },
      ],
    });
  });

  it('should tell the user which legs of the run actually carry the video', async () => {
    const tree = render();
    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    const rendered = text(tree);

    expect(rendered).toContain('Each text carries the video.');
  });

  it('should warn before sending that a large video may not survive MMS', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = render();
    await attach(tree, BIG_VIDEO_ASSET, BIG_PREPARED_VIDEO);

    const warning =
      '12.0 MB is large for a text. iMessage handles it, but anyone on MMS may get a heavily compressed version — or no attachment at all.';

    expect(text(tree)).toContain(warning);

    await startWithoutWaiting(tree, 'Hi {firstname}, watch this.');

    expect(alert).toHaveBeenCalledWith('Large attachment', warning, expect.any(Array));
    // The run waits on the confirmation rather than texting behind it.
    expect(mockSendSMS).not.toHaveBeenCalled();

    alert.mockRestore();
  });

  it('should abandon the run when the large-attachment warning is cancelled', async () => {
    const alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) =>
        (buttons as { text: string; onPress?: () => void }[])[0].onPress?.(),
      );
    const tree = render();
    await attach(tree, BIG_VIDEO_ASSET, BIG_PREPARED_VIDEO);

    await send(tree, 'Hi {firstname}, watch this.');

    expect(mockSendSMS).not.toHaveBeenCalled();

    alert.mockRestore();
  });

  it('should send the video once the large-attachment warning is accepted', async () => {
    const alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) =>
        (buttons as { text: string; onPress?: () => void }[])[1].onPress?.(),
      );
    const tree = render();
    await attach(tree, BIG_VIDEO_ASSET, BIG_PREPARED_VIDEO);

    await send(tree, 'Hi {firstname}, watch this.');

    expect(mockSendSMS).toHaveBeenCalledTimes(1);

    alert.mockRestore();
  });

  it('should not warn about size on an email-only run, which has no MMS ceiling', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = render();
    await attach(tree, BIG_VIDEO_ASSET, BIG_PREPARED_VIDEO);

    act(() => {
      byLabel(tree, 'Send by Email')!.props.onPress();
    });
    await send(tree, 'Hi {firstname}, watch this.');

    expect(alert).not.toHaveBeenCalled();
    expect(mockComposeEmail).toHaveBeenCalledTimes(1);

    alert.mockRestore();
  });

  it('should drop the attachment and restore the add control when it is removed', async () => {
    const tree = render();
    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    await act(async () => {
      byLabel(tree, 'Remove attachment')!.props.onPress();
    });

    expect(byLabel(tree, 'Video attachment')).toBeUndefined();
    expect(byLabel(tree, 'Add photo or video')).toBeDefined();

    await send(tree, 'Hi {firstname}, watch this.');

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Hi Jane, watch this.', undefined);
  });

  it('should label every attachment control for assistive tech', async () => {
    const tree = render();

    const add = byLabel(tree, 'Add photo or video');

    expect(add?.props.accessibilityRole).toBe('button');

    await attach(tree, VIDEO_ASSET, PREPARED_VIDEO);

    const preview = byLabel(tree, 'Video attachment');
    const remove = byLabel(tree, 'Remove attachment');

    expect(preview?.props.accessible).toBe(true);
    expect(remove?.props.accessibilityRole).toBe('button');
  });
});

describe('MessageCircle audio attachment', () => {
  beforeEach(() => {
    mockParams = { circle: 'inner' };
    mockPeople = [person()];
    mockPickerResult = { canceled: true };
    mockDocumentResult = { canceled: true };
    mockPrepared = {
      uri: 'file:///prepared.jpg',
      mimeType: 'image/jpeg',
      filename: 'photo.jpg',
      kind: 'image',
    };
    jest.clearAllMocks();
  });

  it('should offer the iOS-only audio file pick alongside photo or video', () => {
    const tree = render();

    expect(byLabel(tree, 'Add photo or video')).toBeDefined();
    expect(byLabel(tree, 'Add audio file')).toBeDefined();
  });

  it('should pick an existing audio file and warn honestly about where it lands', async () => {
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

    const tree = render();
    await act(async () => {
      await byLabel(tree, 'Add audio file')!.props.onPress();
    });

    const preview = byLabel(tree, 'Audio attachment');
    const rendered = text(tree);

    expect(mockGetDocument).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'audio/*', copyToCacheDirectory: true }),
    );
    expect(preview).toBeDefined();
    expect(rendered).toContain('Audio only sends from iOS Messages');
  });

  it('should hand the audio file to the SMS composer on a text run', async () => {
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

    const tree = render();
    await act(async () => {
      await byLabel(tree, 'Add audio file')!.props.onPress();
    });
    await send(tree, 'Hi {firstname}, have a listen.');

    expect(mockSendSMS).toHaveBeenCalledWith(['5551234567'], 'Hi Jane, have a listen.', {
      attachments: [
        { uri: 'file:///docs/attachment-1.m4a', mimeType: 'audio/mp4', filename: 'Memo.m4a' },
      ],
    });
  });
});

describe('MessageCircle shared-circle (pooled) broadcast', () => {
  const pooled = (over: Partial<PooledContribution> = {}): PooledContribution => ({
    id: 'sc-1:me:p1',
    localContribId: 'p1',
    name: 'Vera Rubin',
    phone: '5551112222',
    email: null,
    note: null,
    photoThumb: null,
    wireId: 'me:p1',
    contributorId: 'me',
    mine: true,
    ...over,
  });

  beforeEach(() => {
    // Opened from a shared circle's "Message all": the `shared` param carries the
    // pool id and `label` its display name — NOT a local circle key.
    mockParams = { shared: 'sc-1', label: 'Book club' };
    mockPeople = [];
    mockRosters = {};
    jest.clearAllMocks();
  });

  it('should title the composer with the shared circle label', () => {
    mockRosters = { 'sc-1': [pooled()] };

    const tree = render();

    expect(text(tree)).toContain('Book club');
  });

  it('should message a PEER’s pooled contact (no local person) by its shared handle', async () => {
    mockRosters = {
      'sc-1': [pooled({ id: 'sc-1:peer:z', localContribId: 'z', name: 'Ada Lovelace', mine: false })],
    };

    const tree = render();
    await flush();
    await send(tree, 'Hi {firstname}, book club soon?');

    expect(mockSendSMS).toHaveBeenCalledWith(
      ['5551112222'],
      'Hi Ada, book club soon?',
      undefined,
    );
  });

  it('should NOT log a touchpoint for ad-hoc pooled recipients (no local person to credit)', async () => {
    mockRosters = { 'sc-1': [pooled()] };

    const tree = render();
    await flush();
    await send(tree, 'Hi {firstname}!');

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(addTouchpoint).not.toHaveBeenCalled();
  });

  it('should de-dupe a contact two members both contributed so it is messaged once', async () => {
    mockRosters = {
      'sc-1': [
        pooled({ id: 'sc-1:me:p1', localContribId: 'p1', name: 'Vera Rubin', phone: '+1 (555) 111-2222' }),
        pooled({ id: 'sc-1:peer:z', localContribId: 'z', name: 'Vera Rubin', phone: '5551112222', mine: false }),
      ],
    };

    const tree = render();
    await flush();
    await send(tree, 'Hi {firstname}!');

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
  });
});
