/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import CircleInviteJoin from './[token]';

// Theme/hooks reach through to the SQLite-backed db (no native binding under
// Jest) — stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockParams = { value: { token: 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op' } as { token?: string } };
const mockReplace = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({ replace: mockReplace, back: mockBack }),
}));

jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: 'Ryan' }),
}));

const mockPreview = jest.fn();
const mockJoin = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  previewCircleInvite: (...args: unknown[]) => mockPreview(...args),
  joinSharedCircle: (...args: unknown[]) => mockJoin(...args),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

async function render(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <CircleInviteJoin />
      </SafeAreaProvider>,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

const byA11yLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label);

beforeEach(() => {
  mockParams.value = { token: 'Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op' };
  mockReplace.mockReset();
  mockBack.mockReset();
  mockPreview.mockReset();
  mockJoin.mockReset();
});

describe('CircleInviteJoin', () => {
  it('should preview the circle name + members from the invite', async () => {
    mockPreview.mockResolvedValue({
      circleId: 'c1',
      name: 'Book club',
      members: [{ participantId: 'o', displayName: 'Ada', role: 'owner' }],
    });

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Book club');
    expect(flat).toContain('Ada');
  });

  it('should join and hand off to the pooled circle on accept', async () => {
    mockPreview.mockResolvedValue({ circleId: 'c1', name: 'Book club', members: [] });
    mockJoin.mockResolvedValue({ circleId: 'c1' });

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Join circle').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockJoin).toHaveBeenCalledWith('Ab3Cd4Ef5Gh6Ij7Kl8Mn9Op', 'Ryan');
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/shared-circle/[id]',
      params: { id: 'c1' },
    });
  });

  it('should show the not-found state when the invite does not resolve', async () => {
    mockPreview.mockResolvedValue(null);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Invite not found');
  });

  it('should expose an accessible Join button', async () => {
    mockPreview.mockResolvedValue({ circleId: 'c1', name: 'Book club', members: [] });

    const tree = await render();

    const join = byA11yLabel(tree, 'Join circle');
    expect(join.props.accessibilityRole).toBe('button');
  });
});
