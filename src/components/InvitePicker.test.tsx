/// <reference types="jest" />
import * as Clipboard from 'expo-clipboard';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { showSuccessToast } from '@/hooks/use-success-toast';
import { getOrCreateAnonId } from '@/lib/analytics';
import { buildInviteUrl } from '@/lib/invite';

import { InvitePicker } from './InvitePicker';

// Clipboard is a native module; stub the one call the copy action makes so the
// press resolves without touching a device pasteboard. `jest.mock` is hoisted
// above the imports by babel.
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));

// The invite link is keyed by the device's anonymous id; pin it so the copied
// value is deterministic.
jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: jest.fn(() => Promise.resolve('anon-123')),
  captureEvent: jest.fn(),
}));

// Assert the success feedback fires without rendering the root-mounted toast.
jest.mock('@/hooks/use-success-toast', () => ({ showSuccessToast: jest.fn() }));

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The picker lists the user's people; an empty list keeps the render focused on
// the copy action under test.
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => [] }));
jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

const setStringAsync = Clipboard.setStringAsync as jest.Mock;

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <InvitePicker visible onClose={jest.fn()} />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const copyButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      n.props.accessibilityLabel === 'Copy invite link',
  );

describe('InvitePicker copy invite link', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should render a labelled copy button', () => {
    const tree = render();

    const button = copyButton(tree);

    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe('Copy invite link');
  });

  it('should copy the invite link and show success feedback when tapped', async () => {
    const tree = render();

    const button = copyButton(tree);
    await act(async () => {
      await button.props.onPress();
    });

    expect(getOrCreateAnonId).toHaveBeenCalledTimes(1);
    expect(setStringAsync).toHaveBeenCalledWith(buildInviteUrl('anon-123'));
    expect(showSuccessToast).toHaveBeenCalledWith('Invite link copied');
  });
});
