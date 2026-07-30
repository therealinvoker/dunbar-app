/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import ShareCircle from './share-circle';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockParams = { value: { circle: 'inner', label: 'Inner' } as { circle?: string; label?: string } };
const mockBack = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({ back: mockBack, replace: mockReplace, push: jest.fn() }),
}));

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));

const mockPeople = {
  value: [
    {
      id: 'p1',
      name: 'Sam Rivera',
      circle: 'inner',
      phone: '+1 555 111 2222',
      email: 'sam@example.com',
      contactNote: 'Met at the conference',
    },
  ] as unknown[],
};
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople.value,
}));
jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: 'Ryan' }),
}));
jest.mock('@/hooks/use-name-order', () => ({
  useDisplayName: () => (name: string) => name,
}));

jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://thedunbar.app',
  isSharedCircleRelayConfigured: () => true,
}));

const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...a: unknown[]) => mockGetSetting(...a),
  setSetting: (...a: unknown[]) => mockSetSetting(...a),
}));

const mockSave = jest.fn();
jest.mock('@/lib/shared-circles/contributions', () => {
  const actual = jest.requireActual('@/lib/shared-circles/contributions');
  return { ...actual, saveSharedContribution: (...a: unknown[]) => mockSave(...a) };
});

const mockCreate = jest.fn();
const mockMint = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  createOwnedSharedCircle: (...a: unknown[]) => mockCreate(...a),
  mintCircleInvite: (...a: unknown[]) => mockMint(...a),
  sharedCircleMapKey: (k: string) => `shared_circle_for:${k}`,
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
        <ShareCircle />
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
  mockParams.value = { circle: 'inner', label: 'Inner' };
  mockBack.mockReset();
  mockReplace.mockReset();
  mockGetSetting.mockReset().mockResolvedValue(undefined);
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockSave.mockReset().mockResolvedValue(true);
  mockCreate.mockReset().mockResolvedValue({ circleId: 'c1', name: 'Inner' });
  mockMint.mockReset().mockResolvedValue({ token: 'tok', url: 'https://thedunbar.app/circle-invite/tok' });
});

describe('ShareCircle', () => {
  it('should contribute only the consented fields (non-selected omitted)', async () => {
    const tree = await render();

    // Include the contact, then turn ON only the Phone field.
    await act(async () => {
      byA11yLabel(tree, 'Contribute Sam Rivera').props.onPress();
    });
    await act(async () => {
      byA11yLabel(tree, 'Share Phone for Sam Rivera').props.onPress();
    });
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0] as [string, Record<string, unknown>];
    expect(circleId).toBe('c1');
    expect(change.name).toBe('Sam Rivera');
    expect(change.phone).toBe('+1 555 111 2222');
    expect(change.email).toBeNull();
    expect(change.note).toBeNull();
    // The local circle → shared circle mapping is persisted.
    expect(mockSetSetting).toHaveBeenCalledWith('shared_circle_for:inner', 'c1');
  });

  it('should not create anything when no one is selected', async () => {
    const tree = await render();

    const create = byA11yLabel(tree, 'Create and share circle');
    // The button is disabled with nothing selected; pressing it is a no-op.
    await act(async () => {
      create.props.onPress?.();
      await Promise.resolve();
    });

    expect(create.props.accessibilityState?.disabled ?? create.props.disabled).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('should surface the invite link after sharing', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Contribute Sam Rivera').props.onPress();
    });
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://thedunbar.app/circle-invite/tok');
  });
});
