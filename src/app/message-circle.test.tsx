/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import MessageCircle from './message-circle';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route param (which circle) without a router root.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ circle: 'inner' }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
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

describe('MessageCircle conversation starter', () => {
  beforeEach(() => {
    mockStarterPicker.props = null;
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
