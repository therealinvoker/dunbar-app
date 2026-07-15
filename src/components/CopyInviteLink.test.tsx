/// <reference types="jest" />
import * as Clipboard from 'expo-clipboard';
import TestRenderer, { act } from 'react-test-renderer';

import { showSuccessToast } from '@/hooks/use-success-toast';
import { getOrCreateAnonId } from '@/lib/analytics';
import { buildInviteUrl } from '@/lib/invite';

import { CopyInviteLink } from './CopyInviteLink';

// Clipboard is a native module; stub the one call this component makes so the
// press resolves without touching a device pasteboard.
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));

// The invite link is keyed by the device's anonymous id; pin it so the copied
// value is deterministic.
jest.mock('@/lib/analytics', () => ({ getOrCreateAnonId: jest.fn(() => Promise.resolve('anon-123')) }));

// Assert the success feedback fires without rendering the root-mounted toast.
jest.mock('@/hooks/use-success-toast', () => ({ showSuccessToast: jest.fn() }));

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const setStringAsync = Clipboard.setStringAsync as jest.Mock;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CopyInviteLink />);
  });
  return tree;
}

describe('CopyInviteLink', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should render a labelled button', () => {
    const tree = render();

    const button = tree.root.find((n) => n.props.accessibilityRole === 'button');

    expect(button.props.accessibilityLabel).toBe('Copy invite link');
  });

  it('should copy the invite link and show success feedback when tapped', async () => {
    const tree = render();

    const button = tree.root.find((n) => n.props.accessibilityRole === 'button');
    await act(async () => {
      await button.props.onPress();
    });

    expect(setStringAsync).toHaveBeenCalledWith(buildInviteUrl('anon-123'));
    expect(getOrCreateAnonId).toHaveBeenCalledTimes(1);
    expect(showSuccessToast).toHaveBeenCalledWith('Invite link copied');
  });
});
