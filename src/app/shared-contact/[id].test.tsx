/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import SharedContactView from './[id]';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockParams = { value: { id: 'c1:peer:p9' } as { id?: string } };
const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({ back: mockBack, push: mockPush }),
}));

const mockListMembers = jest.fn();
const mockListContributions = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
  listSharedCircleContributions: (...a: unknown[]) => mockListContributions(...a),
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
        <SharedContactView />
      </SafeAreaProvider>,
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

beforeEach(() => {
  mockParams.value = { id: 'c1:peer:p9' };
  mockBack.mockReset();
  mockPush.mockReset();
  mockListMembers.mockReset().mockResolvedValue([
    { participantId: 'me', displayName: 'Ryan', role: 'owner' },
    { participantId: 'peer', displayName: 'Ada', role: 'member' },
  ]);
  mockListContributions.mockReset().mockResolvedValue([
    {
      id: 'c1:peer:p9',
      sharedCircleId: 'c1',
      contributorId: 'peer',
      name: 'Kai Nakamura',
      phone: '555-9',
      email: 'kai@x.io',
      note: 'Met at the summit',
      photoThumb: null,
      deleted: 0,
    },
  ]);
});

describe('SharedContactView', () => {
  it('should render only the shared fields (name, phone, email, note) with attribution', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Kai Nakamura');
    expect(flat).toContain('555-9');
    expect(flat).toContain('kai@x.io');
    expect(flat).toContain('Met at the summit');
    // "Shared by" and the member name render as separate text nodes.
    expect(flat).toContain('Shared by');
    expect(flat).toContain('Ada');
  });

  it('should NEVER render a conversations/touchpoints section', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    // A read-only shared contact carries no conversation history — assert none of
    // the conversation UI copy leaks in (those live only on /person/[id]).
    expect(flat).not.toContain('Conversations');
    expect(flat).not.toContain('Touchpoints');
    expect(flat).not.toContain('Last connected');
  });

  it('should resolve the shared-circle id from the leading segment of the route id', async () => {
    await render();

    expect(mockListContributions).toHaveBeenCalledWith('c1');
    expect(mockListMembers).toHaveBeenCalledWith('c1');
  });

  it('should show a graceful unavailable state (never “Circle not found”) when the row is gone', async () => {
    mockListContributions.mockResolvedValue([]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Contact unavailable');
    expect(flat).not.toContain('Circle not found');
  });
});
