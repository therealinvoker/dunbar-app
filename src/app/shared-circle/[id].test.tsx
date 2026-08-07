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
const mockIsMapped = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  getSharedCircle: (...a: unknown[]) => mockGetCircle(...a),
  isSharedCircleMappedLocally: (...a: unknown[]) => mockIsMapped(...a),
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockGetIdentity(...a),
}));

const mockListInvites = jest.fn();
const mockMint = jest.fn();
const mockRevokeInvite = jest.fn();
const mockRevokeMember = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  buildCircleInviteMessage: (label: string, url: string) => `Join "${label}": ${url}`,
  circleInviteSubject: (label: string) => `Join my "${label}" circle on Dunbar`,
  // A lightweight mirror of the real detector (unit-tested in invite-link.test.ts):
  // "@" with a dot → email; otherwise a 7+ digit string → phone; else null.
  detectInviteRecipient: (raw: string) => {
    const t = (raw ?? '').trim();
    if (!t) return null;
    if (t.includes('@')) return t.includes('.') ? { kind: 'email', value: t.toLowerCase() } : null;
    const digits = t.replace(/\D/g, '');
    return digits.length >= 7 ? { kind: 'phone', value: t } : null;
  },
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

// The invite-send flow reuses the native contact picker + the shared email
// composer; drive both without their native/UI dependencies.
const mockPickContact = jest.fn();
jest.mock('@/hooks/use-contact-picker', () => ({
  useContactPicker: () => ({ pickContact: () => mockPickContact(), picking: false }),
}));

const mockComposeEmail = jest.fn((_params: unknown) =>
  Promise.resolve({ outcome: 'sent', client: 'apple' }),
);
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: (p: unknown) => mockComposeEmail(p), picker: null }),
}));

const mockIsSmsAvailable = jest.fn(() => Promise.resolve(true));
const mockSendSMS = jest.fn((_recipients: string[], _body: string, _options?: unknown) =>
  Promise.resolve({ result: 'sent' }),
);
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => mockIsSmsAvailable(),
  sendSMSAsync: (recipients: string[], body: string, options?: unknown) =>
    mockSendSMS(recipients, body, options),
}));

// The inline recipient type-ahead reads the user's own people (Dunbar friends)
// via usePeople; feed it a fixed list per test. The real `personMatchesQuery`
// (pure) does the filtering — only usePeople is mocked, so matching stays honest.
type TestPerson = { id: string; name: string; phone?: string | null; email?: string | null };
let mockPeople: TestPerson[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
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

// A `Pressable` renders one composite instance plus host `View`s that all carry
// its accessibilityLabel, so to COUNT distinct suggestion rows we keep only the
// composite instances (a host node's `type` is a string like "View").
const suggestionLabels = (tree: TestRenderer.ReactTestRenderer, prefix: string): string[] =>
  tree.root
    .findAll(
      (n) =>
        typeof n.type !== 'string' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith(prefix),
    )
    .map((n) => n.props.accessibilityLabel as string);

// Settle the async send flow (mint → composer → reload) across a few microtasks.
const flushSend = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  mockParams.value = { id: 'c1' };
  mockBack.mockReset();
  mockPush.mockReset();
  mockGetCircle.mockReset().mockResolvedValue({ id: 'c1', name: 'Book club' });
  mockListMembers.mockReset().mockResolvedValue([
    { participantId: 'me', displayName: 'Ryan', role: 'owner' },
    { participantId: 'other', displayName: 'Ada', role: 'member' },
  ]);
  mockGetIdentity.mockReset().mockResolvedValue({ participantId: 'me' });
  mockPull.mockReset().mockResolvedValue(0);
  mockIsMapped.mockReset().mockResolvedValue(false);
  mockListInvites.mockReset().mockResolvedValue([]);
  mockMint.mockReset().mockResolvedValue({ token: 'tok', url: 'https://x/tok', relayPersisted: true });
  mockRevokeInvite.mockReset().mockResolvedValue(true);
  mockRevokeMember.mockReset().mockResolvedValue(true);
  mockSetClipboard.mockReset().mockResolvedValue(undefined);
  mockPickContact.mockReset().mockResolvedValue(null);
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
  mockIsSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockPeople = [];
});

/** An owner's view of the circle: enables the Invited section + member Remove. */
const asOwner = () => {
  mockGetCircle.mockResolvedValue({ id: 'c1', name: 'Book club', myRole: 'owner' });
};

describe('SharedCircleView', () => {
  it('should NOT render the pooled-contacts section (heading, add, message-all)', async () => {
    asOwner();
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).not.toContain('Pooled contacts');
    expect(flat).not.toContain('Add your contacts');
    expect(flat).not.toContain('Message all');
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === 'Add contacts to this circle')).toHaveLength(0);
    expect(
      tree.root.findAll((n) => n.props.accessibilityLabel === 'Message everyone in this circle'),
    ).toHaveLength(0);
  });

  it('should still render the header, members, and (owner) invite block', async () => {
    asOwner();
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Book club');
    expect(flat).toContain('joined this shared circle');
    expect(flat).toContain('Invited (');
    expect(byA11yLabel(tree, 'Send invite').props.accessibilityRole).toBe('button');
  });

  it('should describe the circle in one line, without the local-circle reassurance', async () => {
    asOwner();
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('A pooled circle where everyone contributes their own contacts.');
    expect(flat).not.toContain('nothing here changes');
  });

  it('should point at the board for pooled contacts, not at a list in this drawer', async () => {
    // The pooled-contacts section was removed from this view, so "Contacts you
    // add appear below" pointed at nothing. Contributions render as cards in the
    // circle's column on the board instead.
    asOwner();
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('appear as cards in the circle on your board');
    expect(flat).not.toContain('appear below');
  });

  it('should show the not-found state when the circle is unknown and unmapped locally', async () => {
    mockGetCircle.mockResolvedValue(null);
    mockIsMapped.mockResolvedValue(false);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Circle not found');
  });

  it('should degrade to an actionable state (never “Circle not found”) when shared but not synced to this device', async () => {
    mockGetCircle.mockResolvedValue(null);
    mockIsMapped.mockResolvedValue(true);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Not on this device yet');
    expect(flat).not.toContain('Circle not found');
  });

  it('should NOT show the Invited section or member Remove for a non-owner viewer', async () => {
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

  it('should mint a shareable link (no composer) when "+ Invite" is tapped with a blank recipient', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: null });
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://x/tok');
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should mint then open the SMS composer with the invite URL for a phone recipient', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('5551234567');
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: '5551234567' });
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    const [recipients, body] = mockSendSMS.mock.calls[0];
    expect(recipients).toEqual(['5551234567']);
    expect(body).toContain('https://x/tok');
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should mint then open the email composer with the invite URL for an email recipient', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('kai@example.com');
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: 'kai@example.com' });
    expect(mockComposeEmail).toHaveBeenCalledTimes(1);
    const [params] = mockComposeEmail.mock.calls[0] as [{ to: string; subject: string; body: string }];
    expect(params.to).toBe('kai@example.com');
    expect(params.subject).toContain('Book club');
    expect(params.body).toContain('https://x/tok');
    expect(mockSendSMS).not.toHaveBeenCalled();
  });

  it('should refuse an invalid recipient (no mint, no composer, shows an error)', async () => {
    asOwner();
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('Jordan');
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).not.toHaveBeenCalled();
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain('Enter a phone number or email address');
  });

  it('should FAIL LOUD when the invite link cannot be created — no composer opens', async () => {
    asOwner();
    mockMint.mockResolvedValue({ token: 'tok', url: 'https://x/tok', relayPersisted: false });
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('5551234567');
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain("Couldn't create the invite");
  });

  it('should autofill the recipient field from a picked contact (preferring phone)', async () => {
    asOwner();
    mockPickContact.mockResolvedValue({ name: 'Ada', phone: '5559999999', email: 'ada@x.io' });
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Choose a contact to invite').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(byA11yLabel(tree, 'Invite recipient phone or email').props.value).toBe('5559999999');
  });

  it('should use a picked contact name as the invite label on send', async () => {
    asOwner();
    mockPickContact.mockResolvedValue({ name: 'Ada Lovelace', phone: '5559999999', email: null });
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Choose a contact to invite').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: 'Ada Lovelace' });
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
  });

  it('should suggest matching Dunbar friends (with a usable handle) as the owner types', async () => {
    asOwner();
    mockPeople = [
      { id: 'p1', name: 'Ada Lovelace', phone: '5551112222', email: null },
      { id: 'p2', name: 'Alan Turing', phone: null, email: 'alan@x.io' },
      // Matches "a" by name but has NO phone/email → must be excluded.
      { id: 'p3', name: 'Grace Hopper', phone: null, email: null },
    ];
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('a');
      await flushSend();
    });

    const labels = suggestionLabels(tree, 'Invite ');
    expect(labels).toContain('Invite Ada Lovelace (5551112222)');
    expect(labels).toContain('Invite Alan Turing (alan@x.io)');
    // The handle-less friend is never offered (can't be invited).
    expect(labels.some((l) => l.startsWith('Invite Grace'))).toBe(false);
  });

  it('should send to a selected friend’s phone using their name as the invite label', async () => {
    asOwner();
    mockPeople = [{ id: 'p1', name: 'Ada Lovelace', phone: '5551112222', email: 'ada@x.io' }];
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('Ada');
      await flushSend();
    });
    await act(async () => {
      byA11yLabel(tree, 'Invite Ada Lovelace (5551112222)').props.onPress();
      await Promise.resolve();
    });

    // Tapping the suggestion fills the field with the resolved handle (phone
    // preferred) and remembers the name as the label.
    expect(byA11yLabel(tree, 'Invite recipient phone or email').props.value).toBe('5551112222');

    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: 'Ada Lovelace' });
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    const [recipients, body] = mockSendSMS.mock.calls[0];
    expect(recipients).toEqual(['5551112222']);
    expect(body).toContain('https://x/tok');
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should route a selected email-only friend to the email composer', async () => {
    asOwner();
    mockPeople = [{ id: 'p2', name: 'Alan Turing', phone: null, email: 'alan@x.io' }];
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('Alan');
      await flushSend();
    });
    await act(async () => {
      byA11yLabel(tree, 'Invite Alan Turing (alan@x.io)').props.onPress();
      await Promise.resolve();
    });
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockMint).toHaveBeenCalledWith('c1', { label: 'Alan Turing' });
    expect(mockComposeEmail).toHaveBeenCalledTimes(1);
    const [params] = mockComposeEmail.mock.calls[0] as [{ to: string }];
    expect(params.to).toBe('alan@x.io');
    expect(mockSendSMS).not.toHaveBeenCalled();
  });

  it('should still send when the typed value matches no friend (type-ahead stays empty)', async () => {
    asOwner();
    mockPeople = [{ id: 'p1', name: 'Ada Lovelace', phone: '5551112222', email: null }];
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Invite recipient phone or email').props.onChangeText('5559998888');
      await flushSend();
    });

    // A raw number matching no friend surfaces no suggestions…
    expect(suggestionLabels(tree, 'Invite Ada')).toHaveLength(0);

    // …but the manual detect + send flow still works.
    await act(async () => {
      byA11yLabel(tree, 'Send invite').props.onPress();
      await flushSend();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockSendSMS.mock.calls[0][0]).toEqual(['5559998888']);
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
