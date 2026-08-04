/// <reference types="jest" />
import { InteractionManager, Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import ShareCircle, { ShareCircleView } from './share-circle';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The share card defers its identity/roster init behind `InteractionManager` so
// the open transition stays light. Run interactions synchronously in tests so
// the roster/`existingId` effects settle within the render's `act`, exactly as
// they did before the deferral.
beforeAll(() => {
  jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task) => {
    if (typeof task === 'function') (task as () => void)();
    return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
  });
});

const mockParams = {
  value: { circle: 'inner', label: 'Inner' } as {
    circle?: string;
    label?: string;
    sharedId?: string;
  },
};
const mockBack = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.value,
  useRouter: () => ({ back: mockBack, replace: mockReplace, push: jest.fn() }),
}));

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));

// SidePanel resolves to its NATIVE stub (null) under jest's module resolution
// (the real slide-out is `SidePanel.web.tsx`, picked only by the web bundler).
// Stand it in with a pass-through that renders its children and captures props,
// so the web slide-out path (Platform.OS = 'web') and its `onClose` wiring are
// exercisable in tests.
const mockSidePanel = jest.fn();
jest.mock('@/components/SidePanel', () => ({
  SidePanel: (props: { visible?: boolean; children?: unknown }) => {
    mockSidePanel(props);
    return props.visible ? (props.children as never) : null;
  },
}));

const lastSidePanelProps = (): { onClose: () => void } =>
  (mockSidePanel.mock.calls.at(-1)?.[0] ?? {}) as { onClose: () => void };

// Invite delivery: text first, else email. Stub both so tests can assert which
// channel a chosen contact was reached on.
const mockSmsAvailable = jest.fn();
const mockSendSMS = jest.fn();
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => mockSmsAvailable(),
  sendSMSAsync: (...a: unknown[]) => mockSendSMS(...a),
}));

const mockComposeEmail = jest.fn();
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

// Web/desktop text hand-off: expo-sms is native-only, so the invite text opens
// Messages through the app's `sms:` deep link (`openText`). Stub it so tests can
// assert the TEXT-first behavior on web without touching Linking.
const mockOpenText = jest.fn();
jest.mock('@/lib/text-client', () => ({
  openText: (...a: unknown[]) => mockOpenText(...a),
}));

// The invitee picker — capture props so tests can drive its onSelect without
// rendering the full searchable list.
const mockPeoplePicker = jest.fn();
jest.mock('@/components/PeoplePicker', () => ({
  PeoplePicker: (props: Record<string, unknown>) => {
    mockPeoplePicker(props);
    return null;
  },
}));

// Shared-circle member reads for the "Already shared with" roster.
const mockListMembers = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
}));

const mockGetIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockGetIdentity(...a),
}));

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

const mockConfigured = { value: true };
jest.mock('@/lib/config', () => ({
  SHARED_CIRCLE_RELAY_BASE_URL: 'https://thedunbar.app',
  isSharedCircleRelayConfigured: () => mockConfigured.value,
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
  return {
    ...actual,
    saveSharedContribution: (...a: unknown[]) => mockSave(...a),
  };
});

const mockCreate = jest.fn();
const mockMint = jest.fn();
const mockEnsure = jest.fn();
const mockStop = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  createOwnedSharedCircle: (...a: unknown[]) => mockCreate(...a),
  ensureOwnedCircleRegistered: (...a: unknown[]) => mockEnsure(...a),
  mintCircleInvite: (...a: unknown[]) => mockMint(...a),
  stopSharingCircle: (...a: unknown[]) => mockStop(...a),
  sharedCircleMapKey: (k: string) => `shared_circle_for:${k}`,
  sharedCircleShareAtKey: (k: string) => `shared_circle_for_at:${k}`,
  buildCircleInviteMessage: (label: string, url: string) =>
    `Join my "${label}" circle on Dunbar:\n${url}`,
  circleInviteSubject: (label: string) => `Join my "${label}" circle on Dunbar`,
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

// Flush a chain of resolved microtasks so an async onPress handler (create →
// contribute → mint → deliver → reload) fully settles before assertions.
const flush = async (times = 16): Promise<void> => {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
};

beforeEach(() => {
  mockParams.value = { circle: 'inner', label: 'Inner' };
  mockPeople.value = [
    {
      id: 'p1',
      name: 'Sam Rivera',
      circle: 'inner',
      phone: '+1 555 111 2222',
      email: 'sam@example.com',
      contactNote: 'Met at the conference',
    },
  ];
  mockBack.mockReset();
  mockReplace.mockReset();
  mockGetSetting.mockReset().mockResolvedValue(undefined);
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockSave.mockReset().mockResolvedValue(true);
  mockConfigured.value = true;
  mockCreate.mockReset().mockResolvedValue({ circleId: 'c1', name: 'Inner', relayPersisted: true });
  mockEnsure.mockReset().mockResolvedValue(true);
  mockMint
    .mockReset()
    .mockResolvedValue({ token: 'tok', url: 'https://thedunbar.app/circle-invite/tok', relayPersisted: true });
  mockSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
  mockOpenText.mockReset().mockResolvedValue(true);
  mockPeoplePicker.mockClear();
  mockListMembers.mockReset().mockResolvedValue([]);
  mockGetIdentity.mockReset().mockResolvedValue({ participantId: 'me-pid' });
  mockStop.mockReset().mockResolvedValue({ unshared: true, sharedCircleId: 'sc1' });
});

const lastPickerProps = (): Record<string, unknown> =>
  mockPeoplePicker.mock.calls.at(-1)?.[0] ?? {};

describe('ShareCircle', () => {
  it('should contribute the WHOLE circle — every member with ALL fields (incl note)', async () => {
    const tree = await render();

    // Whole-circle share: no per-contact selection, just Create & share.
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0] as [string, Record<string, unknown>];
    expect(circleId).toBe('c1');
    // ALL fields leave the device — name, phone, email AND note.
    expect(change.name).toBe('Sam Rivera');
    expect(change.phone).toBe('+1 555 111 2222');
    expect(change.email).toBe('sam@example.com');
    expect(change.note).toBe('Met at the conference');
    // The local circle → shared circle mapping is persisted.
    expect(mockSetSetting).toHaveBeenCalledWith('shared_circle_for:inner', 'c1');
  });

  it('should present the whole circle with NO per-contact list or per-field chips', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    const contributeSwitches = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Contribute Sam Rivera',
    );
    const fieldChips = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Share Phone for Sam Rivera',
    );

    expect(flat).toContain('Sharing the entire');
    expect(flat).toContain('name, phone, email, notes');
    expect(contributeSwitches).toHaveLength(0);
    expect(fieldChips).toHaveLength(0);
  });

  it('should allow INVITE-ONLY sharing of an EMPTY circle — actionable CTA, mint with zero contributions', async () => {
    // A brand-new circle is always empty; the primary CTA must NOT dead-end.
    mockPeople.value = [];

    const tree = await render();

    const create = byA11yLabel(tree, 'Create and share circle');

    // The CTA is enabled (not a permanent dead disabled button).
    expect(create.props.disabled).toBeFalsy();

    await act(async () => {
      create.props.onPress();
      await flush();
    });

    // The registry-create + invite-mint path runs with ZERO contributions — the
    // circle/invite is created and a valid link produced; contributions pool in
    // later, so `saveSharedContribution` is never called on an empty circle.
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMint).toHaveBeenCalledTimes(1);
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://thedunbar.app/circle-invite/tok');
  });

  it('should show an honest invite-only empty state, not a dead "no contacts" message', async () => {
    mockPeople.value = [];

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());

    expect(flat).toContain('share it as an invite-only pool');
    expect(flat).not.toContain('no contacts to contribute yet');
  });

  it('should keep the EMPTY-circle CTA accessible (button role + label)', async () => {
    mockPeople.value = [];

    const tree = await render();

    const create = byA11yLabel(tree, 'Create and share circle');

    expect(create.props.accessibilityRole).toBe('button');
    expect(create.props.accessibilityLabel).toBe('Create and share circle');
  });

  it('should surface the invite link after sharing', async () => {
    const tree = await render();

    // Sam is included by default, so we can share straight away.
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://thedunbar.app/circle-invite/tok');
    // The "Open pooled circle" affordance was removed — sharing surfaces the
    // invite link only, never a link into the pooled circle view.
    expect(flat).not.toContain('Open pooled circle');
  });

  it('should surface an error and NOT a link when the relay fails to persist the invite', async () => {
    // Relay is live but the invite POST did not persist server-side — the exact
    // condition that used to leave circle_invites empty and hand out a dead link.
    mockMint.mockResolvedValue({
      token: 'tok',
      url: 'https://thedunbar.app/circle-invite/tok',
      relayPersisted: false,
    });

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    const flat = JSON.stringify(tree.toJSON());
    // No dead link is exposed, and an actionable error + retry is shown instead.
    expect(flat).not.toContain('https://thedunbar.app/circle-invite/tok');
    expect(flat).toContain("Couldn't create the invite.");
    expect(byA11yLabel(tree, 'Try again')).toBeTruthy();
  });

  it('should surface an error when the circle fails to register on a live relay', async () => {
    mockCreate.mockResolvedValue({ circleId: 'c1', name: 'Inner', relayPersisted: false });

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain("Couldn't create the invite.");
    // A failed share never delivers a link to a chosen contact.
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should (re)register a STALE local circle before any ops/invite, not skip create', async () => {
    // A local mapping exists (an earlier attempt persisted it locally) but the
    // relay create never went through — registration must be RE-RUN, and when it
    // still fails we abort BEFORE the contribution loop (no /ops storm, no mint,
    // no dead link) rather than blindly posting ops that would all 401.
    mockGetSetting.mockResolvedValue('vRwUnebFHAn4M3HrxW0Bv5G8');
    mockEnsure.mockResolvedValue(false);

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Update shared circle').props.onPress();
      await flush();
    });

    // The existing circle is (re)registered — a brand-new create is NOT used.
    expect(mockEnsure).toHaveBeenCalledTimes(1);
    const [ensuredId] = mockEnsure.mock.calls[0] as [string];
    expect(ensuredId).toBe('vRwUnebFHAn4M3HrxW0Bv5G8');
    expect(mockCreate).not.toHaveBeenCalled();
    // Gated up front: no contributions posted, no invite minted.
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain("Couldn't create the invite.");
  });

  it('should share an EXISTING circle after registration is confirmed, reusing its id', async () => {
    mockGetSetting.mockResolvedValue('vRwUnebFHAn4M3HrxW0Bv5G8');
    mockEnsure.mockResolvedValue(true);

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Update shared circle').props.onPress();
      await flush();
    });

    // Registration confirmed for the existing id → create skipped, ops + invite
    // proceed against that SAME circle id.
    expect(mockEnsure).toHaveBeenCalledTimes(1);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [savedId] = mockSave.mock.calls[0] as [string];
    expect(savedId).toBe('vRwUnebFHAn4M3HrxW0Bv5G8');
    expect(mockMint).toHaveBeenCalledTimes(1);
    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://thedunbar.app/circle-invite/tok');
  });

  it('should still surface the local link when the relay is DORMANT (pre-launch)', async () => {
    // Dormant relay: the invite is intentionally local-only; we still show the
    // link with a "works once enabled" hint rather than an error.
    mockConfigured.value = false;
    mockCreate.mockResolvedValue({ circleId: 'c1', name: 'Inner', relayPersisted: false });
    mockMint.mockResolvedValue({
      token: 'tok',
      url: 'https://thedunbar.app/circle-invite/tok',
      relayPersisted: false,
    });

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('https://thedunbar.app/circle-invite/tok');
    expect(flat).not.toContain("Couldn't create the invite.");
  });

  it('should never render a bare "No one selected yet" empty state', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).not.toContain('No one selected yet');
  });

  it('should let the user pick a contact to share WITH via the people picker', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Choose a contact to share with').props.onPress();
    });

    const pickerProps = lastPickerProps();
    expect(pickerProps.visible).toBe(true);
  });

  it('should TEXT the chosen contact the join link after sharing', async () => {
    const tree = await render();

    // Open the invitee picker first (native mounts it lazily), then drive its
    // onSelect.
    await act(async () => {
      byA11yLabel(tree, 'Choose a contact to share with').props.onPress();
    });
    const onSelect = lastPickerProps().onSelect as (p: unknown) => void;
    await act(async () => {
      onSelect({ id: 'p1', name: 'Sam Rivera', phone: '+1 555 111 2222', email: 'sam@example.com' });
    });
    // Sam is contributed by default; share directly.
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    const [recipients, body] = mockSendSMS.mock.calls[0] as [string[], string];
    expect(recipients).toEqual(['+1 555 111 2222']);
    expect(body).toContain('https://thedunbar.app/circle-invite/tok');
    // A text hand-off means we don't ALSO email.
    expect(mockComposeEmail).not.toHaveBeenCalled();
  });

  it('should TEXT (Messages deep link) a phone+email contact on web/desktop, not email', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    try {
      const tree = await render();

      // A contact with BOTH phone and email must get a TEXT, not an email:
      // expo-sms is unavailable on web, so we hand off to Messages via openText.
      const onSelect = lastPickerProps().onSelect as (p: unknown) => void;
      await act(async () => {
        onSelect({ id: 'p1', name: 'Sam Rivera', phone: '+1 555 111 2222', email: 'sam@example.com' });
      });
      await act(async () => {
        byA11yLabel(tree, 'Create and share circle').props.onPress();
        await flush();
      });

      const [channel, phone, body] = mockOpenText.mock.calls[0] as [string, string, string];
      expect(mockOpenText).toHaveBeenCalledTimes(1);
      expect(channel).toBe('messages');
      expect(phone).toBe('+1 555 111 2222');
      expect(body).toContain('https://thedunbar.app/circle-invite/tok');
      // Text-first: neither the native SMS composer nor email is used.
      expect(mockSendSMS).not.toHaveBeenCalled();
      expect(mockComposeEmail).not.toHaveBeenCalled();
    } finally {
      Platform.OS = originalOS;
    }
  });

  it('should EMAIL a phone+email contact on web/desktop only when the text hand-off fails', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';
    mockOpenText.mockResolvedValue(false);
    try {
      const tree = await render();

      const onSelect = lastPickerProps().onSelect as (p: unknown) => void;
      await act(async () => {
        onSelect({ id: 'p1', name: 'Sam Rivera', phone: '+1 555 111 2222', email: 'sam@example.com' });
      });
      await act(async () => {
        byA11yLabel(tree, 'Create and share circle').props.onPress();
        await flush();
      });

      // Text was attempted first; only its failure falls through to email.
      expect(mockOpenText).toHaveBeenCalledTimes(1);
      expect(mockComposeEmail).toHaveBeenCalledTimes(1);
    } finally {
      Platform.OS = originalOS;
    }
  });

  it('should EMAIL the chosen contact when they have no phone', async () => {
    const tree = await render();

    // Open the invitee picker first (native mounts it lazily), then drive its
    // onSelect.
    await act(async () => {
      byA11yLabel(tree, 'Choose a contact to share with').props.onPress();
    });
    const onSelect = lastPickerProps().onSelect as (p: unknown) => void;
    await act(async () => {
      onSelect({ id: 'p9', name: 'Email Only', email: 'eo@example.com' });
    });
    // Sam is contributed by default; share directly.
    await act(async () => {
      byA11yLabel(tree, 'Create and share circle').props.onPress();
      await flush();
    });

    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockComposeEmail).toHaveBeenCalledTimes(1);
    const emailArgs = mockComposeEmail.mock.calls[0][0] as { to: string; body: string };
    expect(emailArgs.to).toBe('eo@example.com');
    expect(emailArgs.body).toContain('https://thedunbar.app/circle-invite/tok');
  });
});

// Managing an already-shared circle: the share panel shows a single "Share with"
// invite picker plus a read-only "Already shared with" roster of the OTHER
// members. The old "Contacts you've added" withdraw list has been removed.
describe('ShareCircle — already-shared circle (add-to-existing)', () => {
  beforeEach(() => {
    mockParams.value = { sharedId: 'existing-shared-1', label: 'Inner' };
  });

  it('should NOT pre-select anyone in add-to-existing mode (opt-in from all people)', async () => {
    mockListMembers.mockResolvedValue([]);

    const tree = await render();

    // The pool here is ALL people, not a single circle — so nobody is pre-checked
    // and there is nothing to contribute until the user opts a contact in.
    const contribute = byA11yLabel(tree, 'Contribute Sam Rivera');
    const create = byA11yLabel(tree, 'Update shared circle');

    expect(contribute.props.accessibilityState?.checked).toBe(false);
    expect(create.props.accessibilityState?.disabled ?? create.props.disabled).toBeTruthy();
  });

  it('should contribute ALL fields for a picked contact (no per-field chips)', async () => {
    mockListMembers.mockResolvedValue([]);

    const tree = await render();

    // Pick the contact — there are NO per-field chips to configure; picking a
    // person contributes all of their info.
    await act(async () => {
      byA11yLabel(tree, 'Contribute Sam Rivera').props.onPress();
    });
    const fieldChips = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Share Phone for Sam Rivera',
    );
    await act(async () => {
      byA11yLabel(tree, 'Update shared circle').props.onPress();
      await flush();
    });

    expect(fieldChips).toHaveLength(0);
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0] as [string, Record<string, unknown>];
    expect(circleId).toBe('existing-shared-1');
    expect(change).toMatchObject({
      name: 'Sam Rivera',
      phone: '+1 555 111 2222',
      email: 'sam@example.com',
      note: 'Met at the conference',
    });
  });

  it('should list the OTHER members the circle has already been shared with', async () => {
    // The local user (me-pid) is dropped; only the other member's name is shown.
    mockListMembers.mockResolvedValue([
      { id: 'existing-shared-1:me-pid', participantId: 'me-pid', displayName: 'Me' },
      { id: 'existing-shared-1:other-pid', participantId: 'other-pid', displayName: 'Jordan Lee' },
    ]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('Already shared with');
    expect(flat).toContain('Jordan Lee');
    expect(flat).not.toContain('>Me<');
  });

  it('should NOT render a withdraw affordance for shared contacts', async () => {
    mockListMembers.mockResolvedValue([
      { id: 'existing-shared-1:other-pid', participantId: 'other-pid', displayName: 'Jordan Lee' },
    ]);

    const tree = await render();

    const withdraw = tree.root.findAll((n) =>
      String(n.props.accessibilityLabel ?? '').startsWith('Withdraw '),
    );
    expect(withdraw).toHaveLength(0);
  });

  it('should show a sensible empty state when no one else has joined yet', async () => {
    mockListMembers.mockResolvedValue([
      { id: 'existing-shared-1:me-pid', participantId: 'me-pid', displayName: 'Me' },
    ]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain('No one has joined this shared circle yet.');
  });
});

// Managing an already-shared LOCAL circle surfaces a destructive "Stop sharing"
// control (two-step in-panel confirm). Entered by resolving a `shared_circle_for`
// mapping for the circle key, so `existingId` is set alongside `circleKey`.
describe('ShareCircle — stop sharing (manage mode)', () => {
  beforeEach(() => {
    // A live share mapping for the `inner` circle → manage mode.
    mockParams.value = { circle: 'inner', label: 'Inner' };
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc1' : undefined,
    );
  });

  it('should render a Stop sharing control when managing an already-shared circle', async () => {
    const tree = await render();

    const stop = byA11yLabel(tree, 'Stop sharing this circle');

    expect(stop.props.accessibilityRole).toBe('button');
  });

  it('should reveal an in-panel confirmation and un-share on confirm', async () => {
    const tree = await render();

    // First tap reveals the confirm step (nothing torn down yet).
    await act(async () => {
      byA11yLabel(tree, 'Stop sharing this circle').props.onPress();
    });
    const confirm = byA11yLabel(tree, 'Confirm stop sharing');
    expect(mockStop).not.toHaveBeenCalled();

    // Confirming calls the writer for the local circle key and dismisses.
    await act(async () => {
      confirm.props.onPress();
      await flush();
    });

    expect(mockStop).toHaveBeenCalledTimes(1);
    const [circleKey] = mockStop.mock.calls[0] as [string];
    expect(circleKey).toBe('inner');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('should let the user back out of the confirm without un-sharing', async () => {
    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Stop sharing this circle').props.onPress();
    });
    await act(async () => {
      byA11yLabel(tree, 'Keep sharing').props.onPress();
    });

    // Back to the initial control; nothing was torn down.
    const stop = byA11yLabel(tree, 'Stop sharing this circle');
    expect(stop).toBeTruthy();
    expect(mockStop).not.toHaveBeenCalled();
  });

  it('should NOT render a Stop sharing control for a circle that is not shared', async () => {
    mockGetSetting.mockResolvedValue(undefined);

    const tree = await render();

    const stop = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Stop sharing this circle',
    );
    expect(stop).toHaveLength(0);
  });
});

// The Circles board opens ShareCircle as an in-view SidePanel slide-out (web),
// driving its inputs by PROPS and closing via `onClose` — no navigation. The
// `/share-circle` route (default export) keeps working for native / deep-links,
// wiring `onClose` to `router.back()`.
describe('ShareCircle — embeddable slide-out (web)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    mockSidePanel.mockClear();
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  const renderView = async (
    onClose: () => void,
  ): Promise<TestRenderer.ReactTestRenderer> => {
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <SafeAreaProvider initialMetrics={metrics}>
          <ShareCircleView circle="inner" label="Inner" onClose={onClose} />
        </SafeAreaProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    return tree;
  };

  it('should render the whole-circle share flow from PROPS inside a slide-out panel', async () => {
    const tree = await renderView(jest.fn());

    const flat = JSON.stringify(tree.toJSON());

    expect(flat).toContain('Sharing the entire');
  });

  it('should close via the panel using onClose WITHOUT navigating', async () => {
    const onClose = jest.fn();

    await renderView(onClose);
    act(() => {
      lastSidePanelProps().onClose();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    // Embedded slide-out never pops a route.
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('should keep the /share-circle route wrapper working — params in, router.back on close', async () => {
    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    act(() => {
      lastSidePanelProps().onClose();
    });

    // The route reads the same inputs from params and dismisses by popping.
    expect(flat).toContain('Sharing the entire');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
