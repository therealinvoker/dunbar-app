/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { MessagesThreadResult, ThreadItem } from '@/lib/messages-bridge';

// The theme hook reaches through to the SQLite-backed db, which has no native binding under Jest.
// Stub it to the no-db path (which also makes the settings read/write for reactions a safe no-op).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Capture the sheet/picker props instead of rendering the real theme-backed surfaces. Each of these
// presents as a web `Popover` (a null stub off web) or a native `Modal`, so driving them through props
// keeps these tests off the platform split and on the BEHAVIOUR being tested.
const mockActionsSheet = { props: null as Record<string, any> | null };
jest.mock('@/components/ComposeActionsSheet', () => ({
  ComposeActionsSheet: (props: Record<string, any>) => {
    mockActionsSheet.props = props;
    return null;
  },
}));

const mockStarterPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/ConversationStarterPicker', () => ({
  ConversationStarterPicker: (props: Record<string, any>) => {
    mockStarterPicker.props = props;
    return null;
  },
}));

const mockEmojiPicker = { props: null as Record<string, any> | null };
jest.mock('@/components/EmojiReactionPicker', () => ({
  EmojiReactionPicker: (props: Record<string, any>) => {
    mockEmojiPicker.props = props;
    return null;
  },
}));

// Stand in for the real library pick (no native picker under Jest): calling `pickMedia` hands the
// component a ready-made asset through the same `onChange` seam the shared field uses.
const mockAsset = {
  uri: 'file:///picked.jpg',
  filename: 'picked.jpg',
  mimeType: 'image/jpeg',
  kind: 'image' as const,
  displayName: 'vacation.jpg',
};
jest.mock('@/components/AttachmentField/use-media-attachment', () => ({
  useMediaAttachment: (onChange: (next: unknown) => void) => ({
    pickMedia: async () => onChange(mockAsset),
    pickAudio: async () => {},
  }),
}));

import { ConversationSection } from './ConversationSection';

const item = (over: Partial<ThreadItem> = {}): ThreadItem => ({
  id: 'messages:1',
  source: 'messages',
  messageRowId: 1,
  text: 'hello',
  isFromMe: false,
  macSeconds: 1000,
  date: '2026-03-14T17:00:00Z',
  ...over,
});

const makeResult = (over: Partial<MessagesThreadResult> = {}): MessagesThreadResult => ({
  available: true,
  items: [],
  nextCursor: null,
  hasMore: false,
  whatsappAvailable: true,
  focusId: null,
  ...over,
});

async function renderAsync(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return tree;
}

const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label);

// Scoped to HOST buttons: a Pressable renders as a composite plus its host view, both carrying the
// label, so an unfiltered search double-counts one control.
const findAllByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.type === 'string' &&
      n.props.accessibilityRole === 'button' &&
      n.props.accessibilityLabel === label,
  );

/** The resolved (host) element for a button, whose `style` is the flattened array — not the callback. */
const hostByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  findAllByLabel(tree, label)[0];

const composeInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) =>
      typeof n.type === 'string' &&
      n.props.accessibilityLabel === 'Message' &&
      typeof n.props.onChangeText === 'function',
  );

const draftValue = (tree: TestRenderer.ReactTestRenderer): string =>
  composeInput(tree).props.value as string;

/** Every message bubble's a11y label, which is where folded reactions are announced. */
const bubbleLabels = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll(
      (n) =>
        typeof n.type === 'string' &&
        typeof n.props.accessibilityLabel === 'string' &&
        / message(?: from [^:]+)?: /.test(n.props.accessibilityLabel),
    )
    .map((n) => n.props.accessibilityLabel as string);

const PLUS_LABEL = 'Add a starter, invite, or photo';

const baseProps = {
  personId: 'p1',
  personName: 'Ada Lovelace',
  phone: '+15551234567',
  preferredTextChannel: 'messages' as const,
};

beforeEach(() => {
  mockActionsSheet.props = null;
  mockStarterPicker.props = null;
  mockEmojiPicker.props = null;
});

describe('ConversationSection + compose menu', () => {
  it('should offer the + menu to the LEFT of the message field', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    // Both controls live in the compose row; the + must come first so it reads (and tabs) as the
    // leading affordance rather than sitting between the field and Send.
    const row = tree.root.find(
      (n) =>
        typeof n.type === 'string' &&
        n.findAll((d) => d.props.accessibilityLabel === PLUS_LABEL).length > 0 &&
        n.findAll((d) => d.props.accessibilityLabel === 'Message').length > 0,
    );
    const labels = row
      .findAll((n) => typeof n.props.accessibilityLabel === 'string')
      .map((n) => n.props.accessibilityLabel as string);

    expect(labels.indexOf(PLUS_LABEL)).toBeLessThan(labels.indexOf('Message'));
  });

  it('should open the actions sheet when + is pressed', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    expect(mockActionsSheet.props?.visible).toBe(false);

    await act(async () => {
      byLabel(tree, PLUS_LABEL).props.onPress();
    });

    expect(mockActionsSheet.props?.visible).toBe(true);
  });

  it('should hand a picked starter to the draft, personalized to this friend', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    await act(async () => {
      byLabel(tree, PLUS_LABEL).props.onPress();
    });
    await act(async () => {
      mockActionsSheet.props?.onStarter();
    });

    // The sheet gives way to the starter picker (one sheet on screen at a time).
    expect(mockActionsSheet.props?.visible).toBe(false);
    expect(mockStarterPicker.props?.visible).toBe(true);

    await act(async () => {
      mockStarterPicker.props?.onSelect('Hey {firstname}, how have you been…');
    });

    // `{firstname}` resolves for a single recipient rather than being sent literally.
    expect(draftValue(tree)).toBe('Hey Ada, how have you been…');
    expect(mockStarterPicker.props?.visible).toBe(false);
  });

  it('should append the invite link to text already typed instead of replacing it', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    await act(async () => {
      composeInput(tree).props.onChangeText('miss you!');
    });
    await act(async () => {
      byLabel(tree, PLUS_LABEL).props.onPress();
    });
    await act(async () => {
      await mockActionsSheet.props?.onInvite();
    });

    const draft = draftValue(tree);
    expect(draft.startsWith('miss you!')).toBe(true);
    expect(draft).toContain('apps.apple.com');
    expect(mockActionsSheet.props?.visible).toBe(false);
  });

  it('should send a picked photo through the Messages attachment leg', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={jest.fn()}
        setChannel={jest.fn()}
      />,
    );

    await act(async () => {
      byLabel(tree, PLUS_LABEL).props.onPress();
    });
    await act(async () => {
      await mockActionsSheet.props?.onAttach();
    });

    // The pick is visible (and removable) before it's sent.
    expect(findAllByLabel(tree, 'Remove attachment')).toHaveLength(1);

    await act(async () => {
      await byLabel(tree, 'Send').props.onPress();
    });

    expect(sendMessage).toHaveBeenCalledWith('+15551234567', '', {
      uri: 'file:///picked.jpg',
      filename: 'picked.jpg',
      mimeType: 'image/jpeg',
    });
    // Sent → the chip clears, so the next message doesn't silently re-send the photo.
    expect(findAllByLabel(tree, 'Remove attachment')).toHaveLength(0);
  });

  it('should let a photo be removed before sending', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={jest.fn()}
      />,
    );

    await act(async () => {
      await mockActionsSheet.props?.onAttach();
    });
    await act(async () => {
      byLabel(tree, 'Remove attachment').props.onPress();
    });

    expect(findAllByLabel(tree, 'Remove attachment')).toHaveLength(0);
  });

  it('should refuse the attachment row when the send routes through WhatsApp', async () => {
    // WhatsApp is a deep-link hand-off: it carries text, never a file. The row stays visible with an
    // honest reason rather than silently dropping the photo at send time.
    const fetchThread = jest.fn(async () => makeResult({ items: [item()], whatsappAvailable: true }));

    await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        phone="+15551234567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
        openWhatsApp={jest.fn(async () => true)}
      />,
    );

    expect(mockActionsSheet.props?.attachDisabled).toBe(true);
    expect(mockActionsSheet.props?.attachNote).toContain("can't carry a file");
  });

  it('should keep the photo and say so when the send falls back to the paste hand-off', async () => {
    // The fallback copies TEXT and opens Messages; it cannot carry the file, so the pick is kept and
    // the user is told — never cleared as though the photo went out.
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));
    const sendMessage = jest.fn(async () => ({ ok: false, code: 'denied', needsAutomationPermission: true }));
    const openComposer = jest.fn(async () => true);

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        openComposer={openComposer}
        logTouchpoint={jest.fn()}
      />,
    );

    await act(async () => {
      await mockActionsSheet.props?.onAttach();
    });
    await act(async () => {
      await byLabel(tree, 'Send').props.onPress();
    });

    expect(openComposer).toHaveBeenCalled();
    expect(findAllByLabel(tree, 'Remove attachment')).toHaveLength(1);
    const alert = tree.root.find((n) => n.props.accessibilityRole === 'alert');
    expect(alert.props.children).toContain('Photo not attached');
  });
});

describe('ConversationSection emoji reactions', () => {
  // Hover is the trigger and the desktop shell is the only place this thread is read, so the button
  // only exists on web.
  let originalOS: typeof Platform.OS;
  beforeEach(() => {
    originalOS = Platform.OS;
    Platform.OS = 'web';
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  const hoverFirstRow = async (tree: TestRenderer.ReactTestRenderer) => {
    const row = tree.root.find(
      (n) => n.props.accessibilityRole === 'link' && typeof n.props.onHoverIn === 'function',
    );
    await act(async () => {
      row.props.onHoverIn();
    });
    return row;
  };

  it('should keep the react button invisible until the row is hovered', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'big news' })] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    // MOUNTED (so it stays keyboard- and screen-reader reachable) but fully transparent…
    const before = StyleSheet.flatten(hostByLabel(tree, 'React with an emoji').props.style);
    expect(before.opacity).toBe(0);

    await hoverFirstRow(tree);

    // …and revealed on hover, via opacity only, so nothing reflows.
    const after = StyleSheet.flatten(hostByLabel(tree, 'React with an emoji').props.style);
    expect(after.opacity).toBe(1);
    // Same box either way — revealing it must not shift the row.
    expect(after.width).toBe(before.width);
  });

  it('should open the emoji picker for the hovered message', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'big news' })] }));

    const tree = await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    expect(mockEmojiPicker.props?.visible).toBe(false);

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });

    expect(mockEmojiPicker.props?.visible).toBe(true);
    // The picker names its target, since the hover button is hidden behind the sheet.
    expect(mockEmojiPicker.props?.targetPreview).toBe('big news');
  });

  it('should SEND the picked emoji as a message, since Messages has no scriptable tapback', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'big news' })] }));
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const logTouchpoint = jest.fn();

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        logTouchpoint={logTouchpoint}
      />,
    );

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });
    await act(async () => {
      await mockEmojiPicker.props?.onSelect('❤️');
    });

    expect(sendMessage).toHaveBeenCalledWith('+15551234567', '❤️');
    expect(logTouchpoint).toHaveBeenCalledWith('p1', 'text');
  });

  it('should fold the sent emoji onto the message it reacted to', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'big news' })] }));

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={jest.fn(async () => ({ ok: true }))}
        logTouchpoint={jest.fn()}
      />,
    );

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });
    await act(async () => {
      await mockEmojiPicker.props?.onSelect('❤️');
    });

    // The badge lands on the target bubble — and the emoji does NOT appear as its own message row.
    const labels = bubbleLabels(tree);
    expect(labels.some((l) => l.includes('big news') && l.includes('reactions: ❤️'))).toBe(true);
    expect(labels).toHaveLength(1);
    expect(mockEmojiPicker.props?.visible).toBe(false);
  });

  it('should leave NO badge when the reaction send fails', async () => {
    // A badge with nothing sent would be a lie about what the friend can see.
    const fetchThread = jest.fn(async () => makeResult({ items: [item({ text: 'big news' })] }));

    const tree = await renderAsync(
      <ConversationSection
        {...baseProps}
        fetchThread={fetchThread}
        sendMessage={jest.fn(async () => ({ ok: false, code: 'failed' }))}
        openComposer={jest.fn(async () => false)}
        logTouchpoint={jest.fn()}
      />,
    );

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });
    await act(async () => {
      await mockEmojiPicker.props?.onSelect('❤️');
    });

    expect(bubbleLabels(tree).some((l) => l.includes('reactions:'))).toBe(false);
    const alert = tree.root.find((n) => n.props.accessibilityRole === 'alert');
    expect(alert.props.children).toContain('reaction');
  });

  it('should tell the user the emoji goes out as a message, not a tapback', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()] }));

    await renderAsync(
      <ConversationSection {...baseProps} fetchThread={fetchThread} sendMessage={jest.fn()} />,
    );

    expect(mockEmojiPicker.props?.deliveryNote).toContain('as a message');
  });

  it('should route the reaction through WhatsApp when that is the target channel', async () => {
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ source: 'whatsapp', text: 'big news' })], whatsappAvailable: true }),
    );
    const openWhatsApp = jest.fn(async () => true);

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        phone="+15551234567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
        openWhatsApp={openWhatsApp}
        logTouchpoint={jest.fn()}
      />,
    );

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });
    await act(async () => {
      await mockEmojiPicker.props?.onSelect('👍');
    });

    expect(openWhatsApp).toHaveBeenCalledWith('+15551234567', '👍');
    expect(bubbleLabels(tree).some((l) => l.includes('reactions: 👍'))).toBe(true);
  });

  it('reacts via Messages on an iMessage bubble even when the friend defaults to WhatsApp', async () => {
    // Regression: reacting used the composer's RESOLVED channel, so a heart on an iMessage message was
    // routed to WhatsApp (prefilling its input) for a friend whose default channel is WhatsApp. The
    // reaction must follow the BUBBLE's medium (`source`), not the composer.
    const fetchThread = jest.fn(async () =>
      makeResult({ items: [item({ source: 'messages', text: 'big news' })], whatsappAvailable: true }),
    );
    const sendMessage = jest.fn(async () => ({ ok: true }));
    const openWhatsApp = jest.fn(async () => true);

    const tree = await renderAsync(
      <ConversationSection
        personId="p1"
        personName="Ada"
        phone="+15551234567"
        preferredTextChannel="whatsapp"
        fetchThread={fetchThread}
        sendMessage={sendMessage}
        openWhatsApp={openWhatsApp}
        logTouchpoint={jest.fn()}
      />,
    );

    await hoverFirstRow(tree);
    await act(async () => {
      byLabel(tree, 'React with an emoji').props.onPress({});
    });
    await act(async () => {
      await mockEmojiPicker.props?.onSelect('❤️');
    });

    expect(sendMessage).toHaveBeenCalledWith('+15551234567', '❤️');
    expect(openWhatsApp).not.toHaveBeenCalled();
  });

  it('should not offer a react button with no way to send to this friend', async () => {
    const fetchThread = jest.fn(async () => makeResult({ items: [item()], whatsappAvailable: false }));

    const tree = await renderAsync(
      <ConversationSection personId="p1" personName="Ada" fetchThread={fetchThread} />,
    );

    expect(findAllByLabel(tree, 'React with an emoji')).toHaveLength(0);
  });
});
