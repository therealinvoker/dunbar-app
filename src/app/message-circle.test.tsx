/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import MessageCircle from './message-circle';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route params (circle + optional shared body/image) without a
// router root. `mock`-prefixed names are allowed inside a jest.mock factory.
let mockParams: { circle?: string; body?: string; imageUri?: string } = { circle: 'inner' };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// The attachment helpers touch the filesystem (no native fs under Jest); stub
// them so the shared-image prefill effect resolves deterministically.
const mockPrepare = jest.fn((_input: { uri: string }) =>
  Promise.resolve({ uri: 'file:///prepared.jpg', mimeType: 'image/jpeg', filename: 'photo.jpg' }),
);
jest.mock('@/lib/attachment', () => ({
  prepareImageAttachment: (input: { uri: string }) => mockPrepare(input),
  resolveAttachmentNaming: () => ({ mimeType: 'image/jpeg', extension: 'jpg', filename: 'photo.jpg' }),
}));

// The composer lists a circle's members; an empty pool keeps the render focused
// on the compose controls under test.
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => [] }));
jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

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

describe('MessageCircle conversation starter', () => {
  beforeEach(() => {
    mockParams = { circle: 'inner' };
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
    mockStarterPicker.props = null;
    mockPrepare.mockClear();
  });

  it('should seed the message body from a shared body param', () => {
    mockParams = { circle: 'inner', body: 'Read this: https://example.com' };

    const tree = render();
    const input = messageInput(tree);

    expect(input.props.value).toBe('Read this: https://example.com');
  });

  it('should attach a shared image as the compose photo', async () => {
    mockParams = { circle: 'inner', imageUri: 'file:///shared.jpg' };

    const tree = render();
    await flush();

    const remove = byLabel(tree, 'Remove photo');

    expect(mockPrepare).toHaveBeenCalledWith({ uri: 'file:///shared.jpg' });
    expect(remove).toBeDefined();
  });

  it('should be unchanged (empty body, no photo) when opened without shared params', async () => {
    const tree = render();
    await flush();

    const input = messageInput(tree);
    const remove = byLabel(tree, 'Remove photo');

    expect(input.props.value).toBe('');
    expect(remove).toBeUndefined();
    expect(mockPrepare).not.toHaveBeenCalled();
  });
});
