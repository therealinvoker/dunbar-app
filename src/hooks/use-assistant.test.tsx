/// <reference types="jest" />
import { Modal } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { useAssistant, type StartAssistantOptions } from './use-assistant';

// Capture the name InputDialog's props so a test can drive "save my name"
// without rendering the real, theme-backed modal.
const mockDialog = { props: null as Record<string, any> | null };
jest.mock('@/components/InputDialog', () => ({
  InputDialog: (props: Record<string, any>) => {
    mockDialog.props = props;
    return null;
  },
}));

// Card / Text are theme-backed; render them as transparent passthroughs so the
// hook's dialog tree mounts without reaching the (native) SQLite theme store.
jest.mock('@/components/Card', () => ({
  Card: ({ children }: { children?: React.ReactNode }) => children,
}));
jest.mock('@/components/Text', () => ({
  Body: ({ children }: { children?: React.ReactNode }) => children,
  Eyebrow: ({ children }: { children?: React.ReactNode }) => children,
  Muted: ({ children }: { children?: React.ReactNode }) => children,
  Title: ({ children }: { children?: React.ReactNode }) => children,
}));
jest.mock('@/hooks/use-theme', () => ({
  useThemedStyles: () => ({}),
  useColors: () => ({ accent: '#000', white: '#fff' }),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: (args: unknown) => mockPush(args) }),
}));

const mockSetSetting = jest.fn((_key: string, _value: string) => Promise.resolve());
jest.mock('@/data/repository', () => ({
  setSetting: (key: string, value: string) => mockSetSetting(key, value),
}));

let mockIntroFlag: string | undefined;
let mockExplainerFlag: string | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useSetting: (key: string) =>
    key === 'info_request_textback_explainer_dismissed' ? mockExplainerFlag : mockIntroFlag,
}));

// Control the desktop capability probe per test; keep the real dismissed-flag helper + key.
const mockGetCapabilities = jest.fn();
jest.mock('@/lib/assistant-capabilities', () => ({
  ...jest.requireActual('@/lib/assistant-capabilities'),
  getRequestCapabilities: () => mockGetCapabilities(),
}));

const CAPS_LINK_ONLY = { desktop: false, fda: false, llm: false, path2Available: false };
const CAPS_PATH2 = { desktop: true, fda: true, llm: true, path2Available: true };
const CAPS_DESKTOP_NO_PATH2 = { desktop: true, fda: false, llm: false, path2Available: false };

let mockName = '';
const mockSetName = jest.fn((name: string) => {
  mockName = name;
});
jest.mock('@/hooks/use-user-display-name', () => ({
  useUserDisplayName: () => ({ name: mockName, setName: mockSetName }),
}));

// Render the hook inside a throwaway host, exposing `startAssistant` via a
// closure-local ref (mirrors `use-reach-out.test`) and rendering the hook's
// gating dialog so the intro Modal + name InputDialog register in the tree.
function render(): {
  tree: TestRenderer.ReactTestRenderer;
  start: (opts?: StartAssistantOptions) => void;
} {
  const ref: { current: ((opts?: StartAssistantOptions) => void) | null } = { current: null };
  function Host() {
    const { startAssistant, dialog } = useAssistant();
    ref.current = startAssistant;
    return dialog;
  }
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Host />);
  });
  return { tree, start: (opts?: StartAssistantOptions) => ref.current?.(opts) };
}

const introModal = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findByType(Modal);

beforeEach(() => {
  mockPush.mockClear();
  mockSetSetting.mockClear();
  mockSetName.mockClear();
  mockGetCapabilities.mockReset();
  mockDialog.props = null;
  mockIntroFlag = '1';
  mockExplainerFlag = undefined;
  mockName = 'Alex';
});

describe('useAssistant startAssistant', () => {
  it('should open /request-info immediately when intro is seen and a name is set', () => {
    const { start } = render();

    act(() => {
      start({ personId: 'p1', presetFields: ['phone'] });
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', presetFields: 'phone' },
    });
  });

  it('should seed presetFields WITHOUT a lock flag so the picker stays editable', () => {
    const { start } = render();

    act(() => {
      start({ presetFields: ['birthday'] });
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { presetFields: 'birthday' },
    });
  });

  it('should pass lockFields="1" when the caller locks the preset selection', () => {
    const { start } = render();

    act(() => {
      start({ personId: 'p1', presetFields: ['phone'], lockFields: true });
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', presetFields: 'phone', lockFields: '1' },
    });
  });

  it('should ignore a lock flag when there are no preset fields to lock', () => {
    const { start } = render();

    act(() => {
      start({ lockFields: true });
    });

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: {} });
  });

  it('should open /request-info with no params in normal (circle) mode', () => {
    const { start } = render();

    act(() => {
      start();
    });

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: {} });
  });

  it('should prompt for a name first when it is unset, then open after saving', () => {
    mockName = '';
    const { start } = render();

    act(() => {
      start({ presetFields: ['birthday'] });
    });

    const dialogProps = mockDialog.props;

    expect(dialogProps?.visible).toBe(true);
    expect(mockPush).not.toHaveBeenCalled();

    act(() => {
      mockDialog.props?.onSubmit('Jordan');
    });

    expect(mockSetName).toHaveBeenCalledWith('Jordan');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { presetFields: 'birthday' },
    });
  });

  it('should show the first-run intro before opening when the flag is unset', () => {
    mockIntroFlag = undefined;
    const { tree, start } = render();

    act(() => {
      start({ personId: 'p2' });
    });

    const modal = introModal(tree);

    expect(modal.props.visible).toBe(true);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should mark the intro seen and open when the intro is continued', () => {
    mockIntroFlag = undefined;
    const { tree, start } = render();

    act(() => {
      start({ personId: 'p2' });
    });
    const continueBtn = tree.root.find(
      (n) => n.props.accessibilityLabel === 'Continue to the assistant',
    );
    act(() => {
      continueBtn.props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith('assistant_intro_seen', '1');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: { personId: 'p2' } });
  });

  it('should skip the intro sheet but still record it as seen when skipIntro is set', () => {
    mockIntroFlag = undefined;
    const { tree, start } = render();

    act(() => {
      start({ skipIntro: true });
    });

    const modal = introModal(tree);

    expect(modal.props.visible).toBe(false);
    expect(mockSetSetting).toHaveBeenCalledWith('assistant_intro_seen', '1');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: {} });
  });
});

describe('useAssistant · link-vs-text-back explainer (offerTextBack)', () => {
  const findPress = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
    tree.root.find((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function');
  const select = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    act(() => {
      findPress(tree, label).props.onPress();
    });
  const pressContinue = (tree: TestRenderer.ReactTestRenderer) =>
    act(() => {
      findPress(tree, 'Continue').props.onPress();
    });

  it('should NOT show the explainer off-desktop and proceed link-only', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_LINK_ONLY);
    const { start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: { personId: 'p1' } });
  });

  it('should keep Continue disabled (no-op) until one of the two options is selected', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });
    const continueBtn = findPress(tree, 'Continue');

    // Continue reports itself disabled and pressing it does nothing before a pick.
    expect(continueBtn.props.accessibilityState).toEqual({ disabled: true });
    pressContinue(tree);

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should NOT let "Don\'t ask again" alone exit the explainer', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    // Tick the box but pick NO option, then try to continue.
    act(() => {
      findPress(tree, "Don't ask again").props.onPress();
    });
    pressContinue(tree);

    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should send the LINK variant when the user selects "Send a secure link" and continues', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });
    expect(mockPush).not.toHaveBeenCalled();

    select(tree, 'Send a secure link');
    pressContinue(tree);

    // Link path → no textBack param; not persisted (box unticked).
    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: { personId: 'p1' } });
  });

  it('should send the TEXT-BACK variant when the user selects "Let them text back" and continues', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    select(tree, 'Let them text back');
    pressContinue(tree);

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', textBack: '1' },
    });
  });

  it('should persist the CHOSEN option when "Don\'t ask again" is ticked', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    act(() => {
      findPress(tree, "Don't ask again").props.onPress();
    });
    select(tree, 'Let them text back');
    pressContinue(tree);

    // The remembered default is the picked option, not a bare '1'.
    expect(mockSetSetting).toHaveBeenCalledWith('info_request_textback_explainer_dismissed', 'textback');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', textBack: '1' },
    });
  });

  it('should persist "link" as the remembered default when link is chosen with the box ticked', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    act(() => {
      findPress(tree, "Don't ask again").props.onPress();
    });
    select(tree, 'Send a secure link');
    pressContinue(tree);

    expect(mockSetSetting).toHaveBeenCalledWith('info_request_textback_explainer_dismissed', 'link');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: { personId: 'p1' } });
  });

  it('should skip the explainer and reuse a remembered "textback" default', async () => {
    mockExplainerFlag = 'textback';
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', textBack: '1' },
    });
  });

  it('should skip the explainer and reuse a remembered "link" default even when path2 is available', async () => {
    mockExplainerFlag = 'link';
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    // Remembered link wins over the shell's text-back capability.
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request-info', params: { personId: 'p1' } });
  });

  it('should honor a legacy "1" dismiss by defaulting to the shell-appropriate path', async () => {
    mockExplainerFlag = '1'; // dismissed by an older build, no remembered choice
    mockGetCapabilities.mockResolvedValue(CAPS_PATH2);
    const { start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/request-info',
      params: { personId: 'p1', textBack: '1' },
    });
  });

  it('should show the explainer on desktop WITHOUT a selectable text-back option when FDA/LLM are off', async () => {
    mockGetCapabilities.mockResolvedValue(CAPS_DESKTOP_NO_PATH2);
    const { tree, start } = render();

    await act(async () => {
      start({ personId: 'p1', offerTextBack: true });
    });

    // Explainer is shown (desktop), but the text-back CHOICE is not selectable.
    const linkBtn = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Send a secure link' && typeof n.props.onPress === 'function',
    );
    const textBackBtn = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Let them text back' && typeof n.props.onPress === 'function',
    );

    expect(linkBtn).toHaveLength(1);
    expect(textBackBtn).toHaveLength(0); // rendered as an informational note, not a radio
  });
});
