/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import ShareCircle, { ShareCircleView } from './share-circle';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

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

// Shared-circle reads for the withdraw ("Contacts you've added") list.
const mockListContributions = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleContributions: (...a: unknown[]) => mockListContributions(...a),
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
const mockWithdraw = jest.fn();
jest.mock('@/lib/shared-circles/contributions', () => {
  const actual = jest.requireActual('@/lib/shared-circles/contributions');
  return {
    ...actual,
    saveSharedContribution: (...a: unknown[]) => mockSave(...a),
    withdrawSharedContribution: (...a: unknown[]) => mockWithdraw(...a),
  };
});

const mockCreate = jest.fn();
const mockMint = jest.fn();
jest.mock('@/lib/shared-circles/invite-link', () => ({
  createOwnedSharedCircle: (...a: unknown[]) => mockCreate(...a),
  mintCircleInvite: (...a: unknown[]) => mockMint(...a),
  sharedCircleMapKey: (k: string) => `shared_circle_for:${k}`,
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
  mockWithdraw.mockReset().mockResolvedValue(true);
  mockConfigured.value = true;
  mockCreate.mockReset().mockResolvedValue({ circleId: 'c1', name: 'Inner', relayPersisted: true });
  mockMint
    .mockReset()
    .mockResolvedValue({ token: 'tok', url: 'https://thedunbar.app/circle-invite/tok', relayPersisted: true });
  mockSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
  mockOpenText.mockReset().mockResolvedValue(true);
  mockPeoplePicker.mockClear();
  mockListContributions.mockReset().mockResolvedValue([]);
  mockGetIdentity.mockReset().mockResolvedValue({ participantId: 'me-pid' });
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

  it('should block sharing a circle that has no contacts', async () => {
    mockPeople.value = [];

    const tree = await render();

    const create = byA11yLabel(tree, 'Create and share circle');
    const flat = JSON.stringify(tree.toJSON());

    expect(create.props.accessibilityState?.disabled ?? create.props.disabled).toBeTruthy();
    expect(flat).toContain('no contacts to contribute yet');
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

    // Choose the invitee (drive the stubbed picker's onSelect).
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

// Managing an already-shared circle: the share screen lists the user's OWN
// contributed contacts with a per-owner Withdraw affordance (the removal model),
// with a sensible empty state — replacing the old dangling "No one selected yet".
describe('ShareCircle — per-owner removal (add-to-existing)', () => {
  beforeEach(() => {
    mockParams.value = { sharedId: 'existing-shared-1', label: 'Inner' };
  });

  it('should NOT pre-select anyone in add-to-existing mode (opt-in from all people)', async () => {
    mockListContributions.mockResolvedValue([]);

    const tree = await render();

    // The pool here is ALL people, not a single circle — so nobody is pre-checked
    // and there is nothing to contribute until the user opts a contact in.
    const contribute = byA11yLabel(tree, 'Contribute Sam Rivera');
    const create = byA11yLabel(tree, 'Update shared circle');

    expect(contribute.props.accessibilityState?.checked).toBe(false);
    expect(create.props.accessibilityState?.disabled ?? create.props.disabled).toBeTruthy();
  });

  it('should contribute ALL fields for a picked contact (no per-field chips)', async () => {
    mockListContributions.mockResolvedValue([]);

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

  it('should list the user\u2019s own contributions with a Withdraw action', async () => {
    mockListContributions.mockResolvedValue([
      { id: 'me-pid:p1', contributorId: 'me-pid', name: 'Sam Rivera', deleted: 0 },
      { id: 'other-pid:p2', contributorId: 'other-pid', name: 'Not Mine', deleted: 0 },
    ]);

    const tree = await render();

    // Only the user's OWN contribution is offered for withdrawal.
    const withdraw = tree.root.findAll((n) => n.props.accessibilityLabel === 'Withdraw Sam Rivera');
    const notMine = tree.root.findAll((n) => n.props.accessibilityLabel === 'Withdraw Not Mine');
    expect(withdraw.length).toBeGreaterThan(0);
    expect(notMine.length).toBe(0);
  });

  it('should show a sensible empty state when the user has added nobody yet', async () => {
    mockListContributions.mockResolvedValue([]);

    const tree = await render();

    const flat = JSON.stringify(tree.toJSON());
    expect(flat).toContain("You haven't added anyone to this shared circle yet.");
  });

  it('should withdraw the user\u2019s own contribution when tapped', async () => {
    mockListContributions.mockResolvedValue([
      { id: 'me-pid:p1', contributorId: 'me-pid', name: 'Sam Rivera', deleted: 0 },
    ]);

    const tree = await render();

    await act(async () => {
      byA11yLabel(tree, 'Withdraw Sam Rivera').props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockWithdraw).toHaveBeenCalledWith('existing-shared-1', 'p1');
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
