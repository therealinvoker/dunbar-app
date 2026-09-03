/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import RequestInfo from './request-info';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in theme/colors/circles).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Single-contact mode: the pool is exactly this person, so the send loop runs
// once and the circle picker is hidden.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ personId: 'p1' }),
  useRouter: () => ({ back: jest.fn() }),
}));

// The local tracking row is now written at PREVIEW time (mint-on-preview), and a
// separate `markInfoRequestSent` flips it to sent-confirmed. Both are under test.
const mockCreateInfoRequest = jest.fn();
const mockMarkInfoRequestSent = jest.fn();
const mockSetPreferredTextChannel = jest.fn();
const mockGetPerson = jest.fn((..._args: unknown[]) => Promise.resolve(undefined));
jest.mock('@/data/repository', () => ({
  createInfoRequest: (...args: unknown[]) => mockCreateInfoRequest(...args),
  markInfoRequestSent: (...args: unknown[]) => mockMarkInfoRequestSent(...args),
  setPreferredTextChannel: (...args: unknown[]) => mockSetPreferredTextChannel(...args),
  // The channel resolver hydrates the friend's touchpoints (to detect a WhatsApp-only thread) via
  // getPerson; default it to "no extra history" so existing channel expectations are unchanged.
  getPerson: (...args: unknown[]) => mockGetPerson(...args),
}));

// The per-friend "Text via …" chooser. Captured (never rendered) so single-mode
// tests can drive the pick / cancel without the real bottom-sheet / popover.
const mockTextPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/TextClientPicker', () => ({
  TextClientPicker: (props: Record<string, any>) => {
    mockTextPicker.props = props;
    return null;
  },
}));

// WhatsApp hand-off (deep link with wa.me fallback). Native Messages keeps
// expo-sms; desktop Messages keeps the clipboard+open composer — so only the
// WhatsApp channel routes through `openText` here. The pure precedence resolver
// stays REAL (requireActual); only `openText` and the synchronous global-default
// read are stubbed so a test can drive the default without the db.
const mockOpenText = jest.fn();
const mockGetDefaultTextChannelSync = jest.fn((): string | undefined => undefined);
jest.mock('@/lib/text-client', () => ({
  ...jest.requireActual('@/lib/text-client'),
  openText: (...args: unknown[]) => mockOpenText(...args),
  getDefaultTextChannelSync: () => mockGetDefaultTextChannelSync(),
}));

const mockMint = jest.fn();
const mockVerify = jest.fn();
jest.mock('@/lib/info-request-sync', () => ({
  mintInfoRequest: (...args: unknown[]) => mockMint(...args),
  verifyInfoRequestRegistered: (...args: unknown[]) => mockVerify(...args),
}));

const mockSmsAvailable = jest.fn();
const mockSendSMS = jest.fn();
jest.mock('expo-sms', () => ({
  isAvailableAsync: () => mockSmsAvailable(),
  sendSMSAsync: (...args: unknown[]) => mockSendSMS(...args),
}));

// Desktop text hand-off. `sendDesktopMessage` is the TRUE background send (macOS
// Messages via AppleScript); `openDesktopTextComposer` is the clipboard+open
// FALLBACK. Both mocked so the desktop branch can be exercised without a real
// shell; native tests never call either.
const mockSendDesktopMessage = jest.fn();
const mockOpenDesktopText = jest.fn();
jest.mock('@/lib/desktop-text', () => ({
  sendDesktopMessage: (...args: unknown[]) => mockSendDesktopMessage(...args),
  openDesktopTextComposer: (...args: unknown[]) => mockOpenDesktopText(...args),
}));

// Under `Platform.OS === 'web'` the screen wraps its content in a SidePanel; stub
// it to a passthrough so the desktop-branch tests can find the Preview button.
jest.mock('@/components/SidePanel', () => ({
  SidePanel: ({ children }: { children?: React.ReactNode }) => children,
}));

const mockComposeEmail = jest.fn();
jest.mock('@/hooks/use-email-composer', () => ({
  useEmailComposer: () => ({ composeEmail: mockComposeEmail, picker: null }),
}));

jest.mock('@/hooks/use-name-order', () => ({
  useDisplayName: () => (name: string) => name,
}));

jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: 'Alex', setName: jest.fn() }),
}));

jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: jest.fn().mockResolvedValue('anon-1'),
}));

const mockPerson: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: undefined,
  // A remembered channel so the existing native/desktop tests keep their exact
  // paths (no chooser). The picker flow is exercised by dedicated tests that
  // clear this field.
  preferredTextChannel: 'messages',
  mailingAddress: undefined,
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  intervalDays: 30,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

let mockPeople: Person[] = [mockPerson];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

// Trees created during a test, unmounted in afterEach so the compose-time mint
// effect's debounce timer is cleared between tests (an un-cleared 400ms timer
// would otherwise fire mid-later-test and contaminate mint call counts).
let activeTrees: TestRenderer.ReactTestRenderer[] = [];

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <RequestInfo />
      </SafeAreaProvider>,
    );
  });
  activeTrees.push(tree);
  return tree;
}

// The "Send" button starts the send run; it has no accessibility label, so
// locate the pressable that renders the "Send" text.
const sendButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      n.findAll((c) => c.children.includes('Send')).length > 0,
  )[0];

// The editable preview is a multiline TextInput labelled "Message preview".
const messagePreview = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityLabel === 'Message preview');

// The primary CTA pressable — reads "Send" normally and "Try again" after a
// blocked send — so a retry test can press it regardless of the current label.
const primaryCta = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      n.findAll((c) => c.children.includes('Send') || c.children.includes('Try again')).length > 0,
  )[0];

// The friend-update token embedded in the previewed message body, so a test can
// assert the SAME token is what gets minted/registered (no drift with the link
// the user copies).
const previewTokenOf = (tree: TestRenderer.ReactTestRenderer): string | null => {
  const value = messagePreview(tree).props.value as string;
  const match = value.match(/friend-update\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
};

// Let the compose-time mint effect's debounce (PREVIEW_MINT_DEBOUNCE_MS = 400)
// elapse and its async mint settle, using real timers.
const settleComposeMint = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
};

// The "Send by" segments carry an `accessibilityLabel` of `Send by <Label>`
// (which disambiguates them from the identically-worded "Email" field chip), so
// tests can assert a channel is shown/hidden per the friend's contact info.
const sendByOption = (
  tree: TestRenderer.ReactTestRenderer,
  label: 'Text' | 'Email',
): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === `Send by ${label}`);

// True when the rendered tree contains a text node including `substr` — used to
// assert the "Message copied — paste it into Messages to send." done-screen hint,
// which only appears when a desktop text hand-off copied the body to the clipboard.
const treeHasText = (tree: TestRenderer.ReactTestRenderer, substr: string): boolean =>
  tree.root.findAll(
    (n) => Array.isArray(n.children) && n.children.some((c) => typeof c === 'string' && c.includes(substr)),
  ).length > 0;

beforeEach(() => {
  mockPeople = [mockPerson];
  mockCreateInfoRequest.mockReset().mockResolvedValue(undefined);
  mockMarkInfoRequestSent.mockReset().mockResolvedValue(undefined);
  // Default to a landed mint so the existing send paths proceed exactly as before;
  // the fail-loud suite overrides this to exercise a blocked send. `verify` is the
  // send-path fallback check and defaults to registered.
  mockMint.mockReset().mockResolvedValue('ok');
  mockVerify.mockReset().mockResolvedValue(true);
  mockSmsAvailable.mockReset().mockResolvedValue(true);
  mockSendSMS.mockReset().mockResolvedValue({ result: 'sent' });
  mockComposeEmail.mockReset().mockResolvedValue({ outcome: 'sent', client: 'apple' });
  // Default the background send to unavailable so the existing desktop tests
  // exercise the clipboard+open FALLBACK (today's behavior); the dedicated
  // background-send tests below opt into `{ ok: true }`.
  mockSendDesktopMessage.mockReset().mockResolvedValue({ ok: false, code: 'unsupported' });
  mockOpenDesktopText.mockReset().mockResolvedValue(true);
  mockSetPreferredTextChannel.mockReset().mockResolvedValue(undefined);
  mockOpenText.mockReset().mockResolvedValue(true);
  // Default the global messaging app to unset (⇒ per-friend/chooser behavior);
  // the global-default suite overrides it per test.
  mockGetDefaultTextChannelSync.mockReset().mockReturnValue(undefined);
  mockTextPicker.props = null;
});

afterEach(() => {
  act(() => {
    activeTrees.forEach((t) => t.unmount());
  });
  activeTrees = [];
});

describe('RequestInfo mint-on-preview', () => {
  it('should mint + track the token at preview even when the user never confirms a send', async () => {
    // Composer opened but cancelled: the whole point is the link is live to copy,
    // so the token must still be minted + tracked — just NOT flipped to sent.
    mockSendSMS.mockResolvedValue({ result: 'cancelled' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    const reqArgs = mockCreateInfoRequest.mock.calls[0][0];
    expect(reqArgs.personId).toBe('p1');
    expect(reqArgs.medium).toBe('text');
    expect(reqArgs.sent).toBe(false);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });

  it('should mint at preview but leave the request unsent when the SMS composer throws', async () => {
    mockSendSMS.mockRejectedValue(new Error('composer unavailable'));
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });

  it('should flip the tracked request to sent once a text is actually sent', async () => {
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
    // The SAME token is flipped — the send reuses the preview-minted token.
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should reuse the preview-minted token for the send rather than minting a second one', async () => {
    // The composer is prepared (mint) and sent within one run: the send must
    // reuse the token minted at preview — exactly one mint + one local row, and
    // the flip-to-sent keys off that same token (never a fresh mint on send).
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    const mintApiToken = mockMint.mock.calls[0][0].token;
    expect(mintApiToken).toBe(mintedToken);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should NOT mint when the SMS composer is unavailable (Simulator)', async () => {
    mockSmsAvailable.mockResolvedValue(false);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });
});

describe('RequestInfo send fail-loud (never send a dead link)', () => {
  it('should NOT hit the network to mint just from rendering the preview (non-blocking compose)', () => {
    // Minting happens only at send; opening the composer must never block on the
    // backend. The preview still shows the real link built from the stable token.
    const tree = render();

    const preview = messagePreview(tree);
    expect(preview.props.value).toContain('/friend-update/');
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('should BLOCK the send and surface an error when the link cannot be registered', async () => {
    // Mint fails (e.g. a TLS-proxy rejection) AND the fallback GET can't confirm
    // it either → the link would 404 for the friend, so the send is refused.
    mockMint.mockResolvedValue('failed');
    mockVerify.mockResolvedValue(false);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // The link was NEVER handed off, and nothing was flipped to sent.
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
    // A clear, actionable error is shown and the CTA becomes a retry.
    expect(treeHasText(tree, "Couldn't create the private link")).toBe(true);
    expect(treeHasText(tree, 'Try again')).toBe(true);
    // The mint WAS attempted (local row created), and the verify fallback ran.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledTimes(1);
  });

  it('should PROCEED when mint reports failed but the fallback GET confirms the token is live', async () => {
    // A prior mint may have actually landed even though its response was lost;
    // the public GET is the source of truth, so a confirmed-live token still sends.
    mockMint.mockResolvedValue('failed');
    mockVerify.mockResolvedValue(true);
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
    expect(treeHasText(tree, "Couldn't create the private link")).toBe(false);
  });

  it('should retry with the SAME token and send once registration recovers', async () => {
    // First attempt is blocked; the user taps "Try again" after the network
    // recovers. The retry must reuse the SAME token (no orphaned/duplicate rows)
    // and finally send.
    mockMint.mockResolvedValue('failed');
    mockVerify.mockResolvedValue(false);
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });
    expect(mockSendSMS).not.toHaveBeenCalled();
    const firstToken = mockCreateInfoRequest.mock.calls[0][0].token;

    // Network recovers: the next mint lands.
    mockMint.mockResolvedValue('ok');
    await act(async () => {
      await primaryCta(tree).props.onPress();
    });

    // The link is now sent, reusing the SAME token — the local row was created
    // exactly once (no duplicate mint row on retry).
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(firstToken);
    expect(treeHasText(tree, "Couldn't create the private link")).toBe(false);
  });
});

describe('RequestInfo compose-time mint (register the previewed link at creation)', () => {
  it('should mint the previewed link at compose time WITHOUT pressing Send', async () => {
    const tree = render();
    const token = previewTokenOf(tree);
    expect(token).toBeTruthy();

    await settleComposeMint();

    // The link the user can copy is registered — same token as the preview body,
    // with a local tracking row — and NOTHING was sent.
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMint.mock.calls[0][0].token).toBe(token);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest.mock.calls[0][0].token).toBe(token);
    expect(mockCreateInfoRequest.mock.calls[0][0].sent).toBe(false);
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
    // The subtle "ready" hint is shown once registered.
    expect(treeHasText(tree, 'Private link ready')).toBe(true);
  });

  it('should NOT mint synchronously on render (debounced), then mint exactly once after it settles', async () => {
    const tree = render();

    // Nothing fires on mount / per render — the mint is debounced.
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    // While pending, the composer shows the non-blocking "preparing" hint.
    expect(treeHasText(tree, 'Preparing your private link')).toBe(true);

    await settleComposeMint();

    // Exactly one mint for the stable preview token — not one per render.
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
  });

  it('should reuse the compose-minted token on Send without a second mint or row', async () => {
    const tree = render();
    const token = previewTokenOf(tree);

    await settleComposeMint();
    expect(mockMint).toHaveBeenCalledTimes(1);

    mockSendSMS.mockResolvedValue({ result: 'sent' });
    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // The send reuses the SAME compose-minted token: one row, one mint, one send.
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(token);
  });

  it('should keep the composer usable when the compose-time mint fails, and still block Send', async () => {
    // Backend registration fails and the fallback GET can't confirm it either.
    mockMint.mockResolvedValue('failed');
    mockVerify.mockResolvedValue(false);
    const tree = render();

    await settleComposeMint();

    // Composer is NOT frozen — the editable preview (with the link) is still there.
    expect(messagePreview(tree).props.value).toContain('/friend-update/');
    // A subtle, non-blocking not-ready hint is surfaced.
    expect(treeHasText(tree, 'ready yet')).toBe(true);

    // The confirmed Send is still fail-loud blocked (the hard guarantee).
    await act(async () => {
      await sendButton(tree).props.onPress();
    });
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(treeHasText(tree, "Couldn't create the private link")).toBe(true);
  });

  it('should route the compose-time mint through the same mint API on the desktop shell', async () => {
    // Desktop shell: the mint must go through `mintInfoRequest` (which routes via
    // the relay bridge), never a direct webview fetch. Assert the compose mint
    // fires here exactly as on native.
    type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
    const w = window as unknown as ShellGlobal;
    const original = Platform.OS;
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    try {
      const tree = render();
      const token = previewTokenOf(tree);

      await settleComposeMint();

      expect(mockMint).toHaveBeenCalledTimes(1);
      expect(mockMint.mock.calls[0][0].token).toBe(token);
    } finally {
      Platform.OS = original;
      delete w.__DUNBAR_SQLJS_CLIENT__;
    }
  });
});

describe('RequestInfo preview gating (single contact)', () => {
  // A contact for whom we already have every default requested field
  // (mailing address + birthday), plus a phone so they are reachable.
  const fullyKnownPerson: Person = {
    ...mockPerson,
    mailingAddress: '123 Main St',
    birthday: { month: 4, day: 12, year: 1990 },
  };

  it('should keep the Send button enabled when all requested info is present', () => {
    mockPeople = [fullyKnownPerson];

    const tree = render();

    const button = sendButton(tree);
    expect(button.props.disabled).toBe(false);
  });

  it('should mint at preview when previewing a contact whose info we already have', async () => {
    mockPeople = [fullyKnownPerson];
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
  });
});

describe('RequestInfo desktop text hand-off (Messages via clipboard + sms:)', () => {
  // Mark the runtime as the Electron desktop shell so `isDesktopShell()` is true.
  type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
  const w = window as unknown as ShellGlobal;
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
  });
  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should open macOS Messages (never expo-sms) and mark sent on a successful hand-off', async () => {
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // Routed through the desktop composer, NOT expo-sms.
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    const [handle, body] = mockOpenDesktopText.mock.calls[0];
    expect(handle).toBe('5551234567');
    expect(typeof body).toBe('string');
    expect(body.length).toBeGreaterThan(0);

    // Token minted at preview + tracking row, then flipped to sent on the open.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest.mock.calls[0][0].medium).toBe('text');
    expect(mockMint).toHaveBeenCalledTimes(1);
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should mint at preview but leave the request unsent when Messages fails to open', async () => {
    mockOpenDesktopText.mockResolvedValue(false);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    // Link is live to copy, so the token is still minted + tracked — just not sent.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });

  it('should skip (and never mint) a phone-less contact on desktop', async () => {
    mockPeople = [{ ...mockPerson, phone: undefined, email: undefined }];
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockOpenDesktopText).not.toHaveBeenCalled();
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });

  it('should open Messages on desktop even though expo-sms reports unavailable', async () => {
    // The Simulator gate must NOT apply on desktop: expo-sms is always false in
    // the shell, yet the text channel still hands off to Messages.
    mockSmsAvailable.mockResolvedValue(false);
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    expect(mockSendSMS).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
  });
});

describe('RequestInfo desktop Messages background send (AppleScript, no paste)', () => {
  // Mark the runtime as the Electron desktop shell so `isDesktopShell()` is true.
  type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
  const w = window as unknown as ShellGlobal;
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
  });
  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should background-send via Messages, mark sent, and NOT copy to the clipboard on success', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: true });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // Sent in the background — never the clipboard+open fallback, never expo-sms.
    expect(mockSendDesktopMessage).toHaveBeenCalledTimes(1);
    const [handle, body] = mockSendDesktopMessage.mock.calls[0];
    expect(handle).toBe('5551234567');
    expect(typeof body).toBe('string');
    expect(body.length).toBeGreaterThan(0);
    expect(mockOpenDesktopText).not.toHaveBeenCalled();
    expect(mockSendSMS).not.toHaveBeenCalled();

    // Minted at preview + flipped to sent on the successful background send.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);

    // A true background send never copies, so the "paste it into Messages" hint is absent.
    expect(treeHasText(tree, 'paste it into Messages')).toBe(false);
  });

  it('should fall back to clipboard+open (textCopied) when the background send is denied', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'denied' });
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // Attempted the background send, then fell back to the clipboard+open composer.
    expect(mockSendDesktopMessage).toHaveBeenCalledTimes(1);
    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    const [handle, body] = mockOpenDesktopText.mock.calls[0];
    expect(handle).toBe('5551234567');
    expect(typeof body).toBe('string');

    // The fallback open counts as sent (today's behavior), and the paste hint shows.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
    expect(treeHasText(tree, 'paste it into Messages')).toBe(true);
  });

  it('should leave the request unsent when the background send is denied AND the fallback open fails', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'denied' });
    mockOpenDesktopText.mockResolvedValue(false);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendDesktopMessage).toHaveBeenCalledTimes(1);
    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    // Link stays live to copy, so the token is still minted — just not flipped to sent.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });
});

// Flush the microtask/timer queue so the send loop runs up to the point where it
// parks on the (unresolved) chooser promise.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('RequestInfo text-channel chooser (single contact, no remembered channel)', () => {
  // Desktop shell so a Messages pick uses the clipboard+open composer (macOS
  // ignores sms: body params). The chooser itself is single-mode, platform-free.
  type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
  const w = window as unknown as ShellGlobal;
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    // No remembered channel → the Preview must open the chooser first.
    mockPeople = [{ ...mockPerson, preferredTextChannel: undefined }];
  });
  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should open the text-channel picker before texting when no channel is remembered', async () => {
    const tree = render();

    // The run parks on the chooser promise, so DON'T await onPress to completion.
    await act(async () => {
      void sendButton(tree).props.onPress();
      await flush();
    });

    // The chooser is now visible, and nothing has been handed off / minted yet.
    expect(mockTextPicker.props?.visible).toBe(true);
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockOpenDesktopText).not.toHaveBeenCalled();
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it('should persist WhatsApp, launch openText, and mark sent when the user picks WhatsApp', async () => {
    mockOpenText.mockResolvedValue(true);
    const tree = render();

    let runDone!: Promise<unknown>;
    await act(async () => {
      runDone = sendButton(tree).props.onPress();
      await flush();
    });

    await act(async () => {
      mockTextPicker.props!.onSelect('whatsapp');
      await runDone;
    });

    // The pick is remembered on the friend, then launched via the WhatsApp
    // deep-link hand-off (never the desktop Messages composer).
    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'whatsapp');
    expect(mockOpenText).toHaveBeenCalledTimes(1);
    const [channel, phone, body] = mockOpenText.mock.calls[0];
    expect(channel).toBe('whatsapp');
    expect(phone).toBe('5551234567');
    expect(typeof body).toBe('string');
    expect(body.length).toBeGreaterThan(0);
    expect(mockOpenDesktopText).not.toHaveBeenCalled();

    // Minted at preview + flipped to sent on the successful launch.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest.mock.calls[0][0].medium).toBe('text');
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should route a Messages pick through the desktop clipboard+open composer', async () => {
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    let runDone!: Promise<unknown>;
    await act(async () => {
      runDone = sendButton(tree).props.onPress();
      await flush();
    });

    await act(async () => {
      mockTextPicker.props!.onSelect('messages');
      await runDone;
    });

    expect(mockSetPreferredTextChannel).toHaveBeenCalledWith('p1', 'messages');
    // Desktop Messages keeps the clipboard+open composer, NOT openText/expo-sms.
    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockSendSMS).not.toHaveBeenCalled();
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should skip (and never mint) when the chooser is cancelled', async () => {
    const tree = render();

    let runDone!: Promise<unknown>;
    await act(async () => {
      runDone = sendButton(tree).props.onPress();
      await flush();
    });

    await act(async () => {
      mockTextPicker.props!.onCancel();
      await runDone;
    });

    expect(mockSetPreferredTextChannel).not.toHaveBeenCalled();
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockOpenDesktopText).not.toHaveBeenCalled();
    // No hand-off means no minted row and nothing flipped to sent.
    expect(mockCreateInfoRequest).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).not.toHaveBeenCalled();
  });

  it('should use native expo-sms when the user picks Messages on a device', async () => {
    // Native (no desktop shell): a Messages pick keeps the unchanged expo-sms path.
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
    mockSmsAvailable.mockResolvedValue(true);
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    let runDone!: Promise<unknown>;
    await act(async () => {
      runDone = sendButton(tree).props.onPress();
      await flush();
    });

    await act(async () => {
      mockTextPicker.props!.onSelect('messages');
      await runDone;
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockOpenDesktopText).not.toHaveBeenCalled();
    expect(mockMarkInfoRequestSent).toHaveBeenCalledTimes(1);
  });
});

describe('RequestInfo global default (single contact, no remembered channel)', () => {
  beforeEach(() => {
    // A friend with a phone but no per-friend channel, so the global default
    // decides the app (or the chooser opens for 'ask'/unset).
    mockPeople = [{ ...mockPerson, preferredTextChannel: undefined }];
  });

  it('should send via the global WhatsApp default without opening the chooser', async () => {
    mockGetDefaultTextChannelSync.mockReturnValue('whatsapp');
    mockOpenText.mockResolvedValue(true);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // The default resolved the channel — no chooser, straight to the WhatsApp
    // hand-off — and it is NOT persisted as a per-friend override.
    expect(mockTextPicker.props?.visible).toBe(false);
    expect(mockOpenText).toHaveBeenCalledTimes(1);
    expect(mockOpenText.mock.calls[0][0]).toBe('whatsapp');
    expect(mockSetPreferredTextChannel).not.toHaveBeenCalled();
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should send via the global Messages default (native SMS) without opening the chooser', async () => {
    mockGetDefaultTextChannelSync.mockReturnValue('messages');
    mockSmsAvailable.mockResolvedValue(true);
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockTextPicker.props?.visible).toBe(false);
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockSetPreferredTextChannel).not.toHaveBeenCalled();
  });

  it('should still open the chooser when the global default is "ask"', async () => {
    mockGetDefaultTextChannelSync.mockReturnValue('ask');
    const tree = render();

    await act(async () => {
      void sendButton(tree).props.onPress();
      await flush();
    });

    expect(mockTextPicker.props?.visible).toBe(true);
    expect(mockOpenText).not.toHaveBeenCalled();
    expect(mockSendSMS).not.toHaveBeenCalled();
  });
});

describe('RequestInfo editable preview (single contact)', () => {
  it('should render the composed message as an editable, multiline preview', () => {
    const tree = render();

    const preview = messagePreview(tree);

    expect(typeof preview.props.value).toBe('string');
    // Opens with the ◎ bullseye greeting (no DUNBAR ASSISTANT banner anymore).
    expect(preview.props.value).toContain('◎ Hi Jane,');
    expect(preview.props.value).not.toContain('DUNBAR ASSISTANT');
    // Personalized with the friend's first name and carrying the private link.
    expect(preview.props.value).toContain('Hi Jane,');
    expect(preview.props.value).toContain('/friend-update/');
    expect(preview.props.multiline).toBe(true);
  });

  it('should send exactly the edited preview text (native SMS)', async () => {
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    act(() => {
      messagePreview(tree).props.onChangeText('Custom edited message with a link');
    });

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    const [recipients, body] = mockSendSMS.mock.calls[0];

    expect(recipients).toEqual(['5551234567']);
    expect(body).toBe('Custom edited message with a link');
  });

  it('should disable Send when the preview is emptied', () => {
    const tree = render();

    act(() => {
      messagePreview(tree).props.onChangeText('   ');
    });

    expect(sendButton(tree).props.disabled).toBe(true);
  });
});

describe('RequestInfo Send label + edited desktop fallback', () => {
  // Mark the runtime as the Electron desktop shell so `isDesktopShell()` is true.
  type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
  const w = window as unknown as ShellGlobal;
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
  });
  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should label the primary CTA "Send"', () => {
    const tree = render();

    const btn = sendButton(tree);

    expect(btn).toBeDefined();
    expect(btn.findAll((n) => n.children.includes('Send')).length).toBeGreaterThan(0);
  });

  it('should fall back to the desktop prefill (clipboard+open) with the EDITED body when the background send is denied', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'denied' });
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    act(() => {
      messagePreview(tree).props.onChangeText('Edited desktop body');
    });

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // The true background send is attempted first with the edited body...
    expect(mockSendDesktopMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDesktopMessage.mock.calls[0][1]).toBe('Edited desktop body');
    // ...then, on denial, it falls back to the working desktop prefill
    // (clipboard + open Messages) with the SAME edited body.
    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    expect(mockOpenDesktopText.mock.calls[0][1]).toBe('Edited desktop body');
  });
});

describe('RequestInfo Send-by channel visibility (single contact)', () => {
  it('should offer BOTH Text and Email when the friend has a phone and an email', () => {
    mockPeople = [{ ...mockPerson, phone: '5551234567', email: 'jane@example.com' }];

    const tree = render();

    expect(sendByOption(tree, 'Text').length).toBeGreaterThan(0);
    expect(sendByOption(tree, 'Email').length).toBeGreaterThan(0);
  });

  it('should offer only Text (no Email) when the friend has a phone but no email', () => {
    mockPeople = [{ ...mockPerson, phone: '5551234567', email: undefined }];

    const tree = render();

    expect(sendByOption(tree, 'Text').length).toBeGreaterThan(0);
    expect(sendByOption(tree, 'Email')).toHaveLength(0);
  });

  it('should still offer Text (via the email handle) plus Email when the friend has an email but no phone', () => {
    mockPeople = [{ ...mockPerson, phone: undefined, email: 'jane@example.com' }];

    const tree = render();

    expect(sendByOption(tree, 'Text').length).toBeGreaterThan(0);
    expect(sendByOption(tree, 'Email').length).toBeGreaterThan(0);
  });

  it('should offer NO Send-by channels when the friend has neither a phone nor an email', () => {
    mockPeople = [{ ...mockPerson, phone: undefined, email: undefined }];

    const tree = render();

    expect(sendByOption(tree, 'Text')).toHaveLength(0);
    expect(sendByOption(tree, 'Email')).toHaveLength(0);
  });

  it('should no longer render the "Available" channel option', () => {
    const tree = render();

    expect(treeHasText(tree, 'Available')).toBe(false);
  });

  it('should not render the reach-summary copy line in single-contact mode', () => {
    const tree = render();

    // The "<scope> · N will get a text, M skipped (no contact info)" summary is
    // circle/bulk-only now; single-contact mode has no reach summary line.
    expect(treeHasText(tree, 'will get a text')).toBe(false);
    expect(treeHasText(tree, 'skipped')).toBe(false);
  });
});

describe('RequestInfo email-as-Messages-handle fallback (no phone)', () => {
  // Desktop shell so the Text path routes through macOS Messages.
  type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
  const w = window as unknown as ShellGlobal;
  const ORIGINAL_OS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
    w.__DUNBAR_SQLJS_CLIENT__ = {};
    // Email-only friend, and NO remembered channel so we'd normally open the
    // WhatsApp/Messages chooser — but a phone-less friend must skip it entirely.
    mockPeople = [
      { ...mockPerson, phone: undefined, email: 'jane@example.com', preferredTextChannel: undefined },
    ];
  });
  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
  });

  it('should background-send through desktop Messages using the EMAIL as the handle', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: true });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendDesktopMessage).toHaveBeenCalledTimes(1);
    const [handle, body] = mockSendDesktopMessage.mock.calls[0];
    expect(handle).toBe('jane@example.com');
    expect(typeof body).toBe('string');
    expect(body.length).toBeGreaterThan(0);
    // Minted as a TEXT request and flipped to sent on the successful send.
    expect(mockCreateInfoRequest).toHaveBeenCalledTimes(1);
    expect(mockCreateInfoRequest.mock.calls[0][0].medium).toBe('text');
    const mintedToken = mockCreateInfoRequest.mock.calls[0][0].token;
    expect(mockMarkInfoRequestSent).toHaveBeenCalledWith(mintedToken);
  });

  it('should NOT offer the WhatsApp sub-option (chooser stays closed) for an email-only friend', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: true });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    // WhatsApp needs a phone number, so the chooser is never opened and openText
    // (the WhatsApp deep-link hand-off) is never called.
    expect(mockTextPicker.props?.visible).toBe(false);
    expect(mockOpenText).not.toHaveBeenCalled();
  });

  it('should fall back to clipboard+open with the email handle when the background send is denied', async () => {
    mockSendDesktopMessage.mockResolvedValue({ ok: false, code: 'denied' });
    mockOpenDesktopText.mockResolvedValue(true);
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockOpenDesktopText).toHaveBeenCalledTimes(1);
    expect(mockOpenDesktopText.mock.calls[0][0]).toBe('jane@example.com');
  });

  it('should pass the email to the native Messages sheet (expo-sms) on a device', async () => {
    Platform.OS = ORIGINAL_OS;
    delete w.__DUNBAR_SQLJS_CLIENT__;
    mockSmsAvailable.mockResolvedValue(true);
    mockSendSMS.mockResolvedValue({ result: 'sent' });
    const tree = render();

    await act(async () => {
      await sendButton(tree).props.onPress();
    });

    expect(mockSendSMS).toHaveBeenCalledTimes(1);
    expect(mockSendSMS.mock.calls[0][0]).toEqual(['jane@example.com']);
  });
});
