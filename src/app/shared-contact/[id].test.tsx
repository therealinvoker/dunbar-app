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
const mockListEvictions = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
  listSharedCircleContributions: (...a: unknown[]) => mockListContributions(...a),
  listSharedCircleEvictions: (...a: unknown[]) => mockListEvictions(...a),
  localContribIdOf: (rowId: string) => rowId.split(':').slice(2).join(':'),
}));

// The eviction WRITE path is covered end-to-end in
// `two-participant-convergence.test.ts`; here it is stubbed so these tests can
// assert what the screen DOES with it.
const mockEvict = jest.fn();
jest.mock('@/lib/shared-circles/evictions', () => ({
  ...jest.requireActual('@/lib/shared-circles/evictions'),
  evictSharedContribution: (...a: unknown[]) => mockEvict(...a),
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
  mockEvict.mockReset().mockResolvedValue(true);
  mockListEvictions.mockReset().mockResolvedValue([]);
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

describe('SharedContactView removing a peer’s contact from the pool', () => {
  /** Every node carrying the destructive action's accessibility label. */
  function removeButton(tree: TestRenderer.ReactTestRenderer) {
    return tree.root.findAll(
      (n) => n.props?.accessibilityLabel === 'Remove from this shared circle',
    );
  }

  /** Press it — the pressable that OWNS the handler, not the host node it renders. */
  async function pressRemove(tree: TestRenderer.ReactTestRenderer) {
    const pressable = tree.root.findAll(
      (n) =>
        n.props?.accessibilityLabel === 'Remove from this shared circle' &&
        typeof n.props?.onPress === 'function',
    )[0];
    await act(async () => {
      pressable.props.onPress();
    });
  }

  it('should offer a removal action on a contact someone else contributed', async () => {
    const tree = await render();

    const labelled = removeButton(tree).length;

    expect(labelled).toBeGreaterThan(0);
  });

  it('should confirm before removing, rather than acting on the first press', async () => {
    const tree = await render();

    await pressRemove(tree);

    expect(mockEvict).not.toHaveBeenCalled();
  });

  it('should say what removal actually does — leaves the pool, contributor’s own copy untouched', async () => {
    const tree = await render();

    await pressRemove(tree);
    const flat = JSON.stringify(tree.toJSON());

    expect(flat).toContain(
      "Kai Nakamura will leave this shared circle for everyone in it. Ada's own copy of this contact isn't affected, and they can share them again.",
    );
  });

  it('should evict by the WIRE contribution id, not the circle-scoped row id', async () => {
    // The row id is `<circle>:<contributor>:<local>`; an eviction targets
    // `<contributor>:<local>`. Sending the wrong one would name a contribution
    // that exists nowhere and hide nothing.
    const tree = await render();

    await pressRemove(tree);
    await act(async () => {
      tree.root.findAll((n) => n.props?.visible === true && !!n.props?.onConfirm)[0].props.onConfirm();
      await Promise.resolve();
    });

    expect(mockEvict).toHaveBeenCalledWith('c1', 'peer:p9');
  });

  it('should treat an already-evicted contribution as gone, matching the pooled view', async () => {
    mockListEvictions.mockResolvedValue([
      {
        id: 'c1:me:ev1',
        sharedCircleId: 'c1',
        contributorId: 'me',
        targetContributionId: 'peer:p9',
        updatedAt: 900,
        revoked: 0,
      },
    ]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Contact unavailable');
  });

  it('should note WHO removed a contact its contributor has since re-added', async () => {
    mockListContributions.mockResolvedValue([
      {
        id: 'c1:peer:p9',
        sharedCircleId: 'c1',
        contributorId: 'peer',
        name: 'Kai Nakamura',
        phone: null,
        email: null,
        note: null,
        photoThumb: null,
        deleted: 0,
        reAddedAt: 1000,
      },
    ]);
    mockListEvictions.mockResolvedValue([
      {
        id: 'c1:me:ev1',
        sharedCircleId: 'c1',
        contributorId: 'me',
        targetContributionId: 'peer:p9',
        updatedAt: 900,
        revoked: 0,
      },
    ]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Removed from this circle by');
  });
});
