/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import SharedCircleView from './[id]';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockParams = { value: { id: 'c1' } as { id?: string } };
const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({ back: mockBack, push: mockPush }),
}));

const mockGetCircle = jest.fn();
const mockListMembers = jest.fn();
const mockListContributions = jest.fn();
const mockIsMapped = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  getSharedCircle: (...a: unknown[]) => mockGetCircle(...a),
  isSharedCircleMappedLocally: (...a: unknown[]) => mockIsMapped(...a),
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
  listSharedCircleContributions: (...a: unknown[]) => mockListContributions(...a),
  // Pure id helper; mirror the real 3-part-aware implementation so the screen's
  // withdraw path recovers the localContribId from a circle-scoped row id.
  localContribIdOf: (rowId: string) => {
    const parts = rowId.split(':');
    return parts.length >= 3 ? parts.slice(2).join(':') : parts.slice(1).join(':');
  },
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockGetIdentity(...a),
}));

const mockWithdraw = jest.fn();
jest.mock('@/lib/shared-circles/contributions', () => ({
  withdrawSharedContribution: (...a: unknown[]) => mockWithdraw(...a),
}));

const mockListInvites = jest.fn();
const mockMint = jest.fn();
const mockRevokeInvite = jest.fn();
const mockRevokeMember = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  buildCircleInviteMessage: (label: string, url: string) => `Join "${label}": ${url}`,
  listPendingInvites: (...a: unknown[]) => mockListInvites(...a),
  mintCircleInvite: (...a: unknown[]) => mockMint(...a),
  revokeCircleInvite: (...a: unknown[]) => mockRevokeInvite(...a),
  revokeCircleMember: (...a: unknown[]) => mockRevokeMember(...a),
}));

const mockSetClipboard = jest.fn();
jest.mock('expo-clipboard', () => ({
  setStringAsync: (...a: unknown[]) => mockSetClipboard(...a),
}));

const mockPull = jest.fn();
jest.mock('@/lib/shared-circles/scheduler', () => ({
  pullSharedCircles: (...a: unknown[]) => mockPull(...a),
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
        <SharedCircleView />
      </SafeAreaProvider>,
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

const byA11yLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === label);

beforeEach(() => {
  mockParams.value = { id: 'c1' };
  mockBack.mockReset();
  mockPush.mockReset();
  mockGetCircle.mockReset().mockResolvedValue({ id: 'c1', name: 'Book club' });
  mockListMembers.mockReset().mockResolvedValue([
    { participantId: 'me', displayName: 'Ryan', role: 'owner' },
    { participantId: 'other', displayName: 'Ada', role: 'member' },
  ]);
  mockListContributions.mockReset().mockResolvedValue([
    // Circle-scoped ids: `<circle>:<participantId>:<localContribId>` (Case B).
    { id: 'c1:me:p1', contributorId: 'me', name: 'Sam', phone: '555', email: null, note: null },
    { id: 'c1:other:p9', contributorId: 'other', name: 'Kai', phone: null, email: 'kai@x.io', note: null },
  ]);
  mockGetIdentity.mockReset().mockResolvedValue({ participantId: 'me' });
  mockWithdraw.mockReset().mockResolvedValue(true);
  mockPull.mockReset().mockResolvedValue(0);
  mockIsMapped.mockReset().mockResolvedValue(false);
  mockListInvites.mockReset().mockResolvedValue([]);
  mockMint.mockReset().mockResolvedValue({ token: 'tok', url: 'https://x/tok', relayPersisted: true });
  mockRevokeInvite.mockReset().mockResolvedValue(true);
  mockRevokeMember.mockReset().mockResolvedValue(true);
  mockSetClipboard.mockReset().mockResolvedValue(undefined);
});

/** An owner's view of the circle: enables the Invited section + member Remove. */
const asOwner = () => {
  mockGetCircle.mockResolvedValue({ id: 'c1', name: 'Book club', myRole: 'owner' });
};

describe('SharedCircleView', () => {
  it('should render pooled contributions with contributor attribution', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Sam');
    expect(flat).toContain('Kai');
    expect(flat).toContain('Shared by you');
    expect(flat).toContain('Shared by Ada');
  });

  it('should offer a withdraw affordance only on the viewer’s own contributions', async () => {
    const tree = await render();

    const mine = byA11yLabel(tree, 'Withdraw Sam');
    expect(mine.props.accessibilityRole).toBe('button');
    const others = tree.root.findAll((n) => n.props.accessibilityLabel === 'Withdraw Kai');
    expect(others).toHaveLength(0);
  });

  it('should tombstone via withdrawSharedContribution using the local id half', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Withdraw Sam').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockWithdraw).toHaveBeenCalledWith('c1', 'p1');
  });

  it('should let a member ADD their own contacts to the pool (contribution flow)', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Add contacts to this circle').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/share-circle',
      params: { sharedId: 'c1', label: 'Book club' },
    });
  });

  it('should broadcast to the pool via the shared-scoped composer when Message all is tapped', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Message everyone in this circle').props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/message-circle',
      params: { shared: 'c1', label: 'Book club' },
    });
  });

  it('should hide Message all when nothing is pooled yet', async () => {
    mockListContributions.mockResolvedValue([]);

    const tree = await render();

    const messageAll = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Message everyone in this circle',
    );
    expect(messageAll).toHaveLength(0);
  });

  it('should clarify that members are participants, distinct from pooled contacts', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('joined this shared circle. Contacts you add appear below.');
    expect(flat).toContain('The contacts everyone has contributed to this circle.');
  });

  it('should show the not-found state when the circle is unknown and unmapped locally', async () => {
    mockGetCircle.mockResolvedValue(null);
    mockIsMapped.mockResolvedValue(false);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Circle not found');
  });

  it('should degrade to an actionable state (never “Circle not found”) when shared but not synced to this device', async () => {
    // The phone case: a `shared_circle_for` mapping points here (→ the "Shared"
    // badge routed us in) but the relay-only registry row never landed locally.
    mockGetCircle.mockResolvedValue(null);
    mockIsMapped.mockResolvedValue(true);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Not on this device yet');
    expect(flat).not.toContain('Circle not found');
  });

  it('should NOT show the Invited section or member Remove for a non-owner viewer', async () => {
    // Default circle has no owner role for this device.
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).not.toContain('Invited (');
    const removes = tree.root.findAll((n) => n.props.accessibilityLabel === 'Remove Ada');
    expect(removes).toHaveLength(0);
  });

  it('should list pending invites with a Revoke action for the owner', async () => {
    asOwner();
    mockListInvites.mockResolvedValue([
      { token: 'tok1', label: 'Alex', url: 'https://x/tok1', createdAt: null, expiresAt: '2099-01-05T00:00:00.000Z' },
    ]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Alex');
    const revoke = byA11yLabel(tree, 'Revoke invite Alex');
    expect(revoke.props.accessibilityRole).toBe('button');
  });

  it('should revoke a pending invite when the owner taps Revoke', async () => {
    asOwner();
    mockListInvites.mockResolvedValue([
      { token: 'tok1', label: 'Alex', url: 'https://x/tok1', createdAt: null, expiresAt: '2099-01-05T00:00:00.000Z' },
    ]);
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Revoke invite Alex').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockRevokeInvite).toHaveBeenCalledWith('c1', 'tok1');
  });

  it('should mint an optionally-named invite and surface a copyable link', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invitee name (optional)').props.onChangeText('Jordan');
    });
    await act(async () => {
      byA11yLabel(tree, 'Create invite link').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: 'Jordan' });
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://x/tok');
  });

  it('should let the owner remove a joined (non-owner) member', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Remove Ada').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockRevokeMember).toHaveBeenCalledWith('c1', 'other');
  });

  it('should never offer to remove the owner themselves', async () => {
    asOwner();
    const tree = await render();

    const selfRemove = tree.root.findAll((n) => n.props.accessibilityLabel === 'Remove Ryan');
    expect(selfRemove).toHaveLength(0);
  });
});
