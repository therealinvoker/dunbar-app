/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import SyncDevicesServer from './sync-devices';

// The screen reaches theme/colors through the SQLite-backed db, which has no native binding under
// Jest. Stub it to the no-db path (built-in theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), canGoBack: () => false, replace: jest.fn() }),
}));

const mockSetString = jest.fn().mockResolvedValue(undefined);
jest.mock('expo-clipboard', () => ({ setStringAsync: (...a: unknown[]) => mockSetString(...a) }));

// Capture the server callbacks so a test can simulate the peer's convergence call-back.
let serverCallbacks: { onConverged?: () => void; onConvergeError?: (e: unknown) => void } = {};
const mockStop = jest.fn();
const mockStartSyncDevicesServer = jest.fn();
jest.mock('@/lib/db-handoff', () => ({
  startSyncDevicesServer: (opts: typeof serverCallbacks) => {
    serverCallbacks = opts;
    return mockStartSyncDevicesServer(opts);
  },
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const DEEP_LINK = 'dunbar://import?host=10.0.0.9&port=6000&token=ptok&mode=syncdevices';

let currentTree: TestRenderer.ReactTestRenderer | null = null;

async function renderScreen(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <SyncDevicesServer />
      </SafeAreaProvider>,
    );
  });
  currentTree = tree;
  return tree;
}

function textOf(node: ReactTestInstance): string {
  const kids = node.props.children;
  return Array.isArray(kids) ? kids.map((k) => String(k ?? '')).join('') : String(kids ?? '');
}

/** True when any rendered <Text> matches `re`. */
function hasText(tree: TestRenderer.ReactTestRenderer, re: RegExp): boolean {
  return tree.root
    .findAll((n) => typeof n.type === 'string' && (n.type as string) === 'Text')
    .some((t) => re.test(textOf(t)));
}

function findButton(tree: TestRenderer.ReactTestRenderer, label: RegExp): ReactTestInstance | undefined {
  return tree.root
    .findAll((n) => n.props.accessibilityRole === 'button')
    .find((n) => {
      const texts = n.findAll((c) => typeof c.type === 'string' && (c.type as string) === 'Text');
      return texts.some((t) => label.test(textOf(t)));
    });
}

describe('SyncDevicesServer screen', () => {
  beforeEach(() => {
    mockStartSyncDevicesServer.mockReset();
    mockSetString.mockClear();
    mockStop.mockClear();
    serverCallbacks = {};
  });

  // Unmount after each test (flushing any trailing async setState inside act) so a late server
  // resolution can't re-render into the torn-down RN test environment and log a spurious error.
  afterEach(async () => {
    await act(async () => {
      currentTree?.unmount();
      await Promise.resolve();
    });
    currentTree = null;
  });

  it('should start the LAN server and feature the Scan QR primary with desktop instructions', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();

    expect(mockStartSyncDevicesServer).toHaveBeenCalledTimes(1);
    const scanHeadline = hasText(tree, /Scan the QR on your/i);
    const desktopPath = hasText(tree, /Settings ▸ Pair devices/i);

    expect(scanHeadline).toBe(true);
    expect(desktopPath).toBe(true);
  });

  it('should not render a dead "Open Camera" button, only a clear instruction to use the Camera app', async () => {
    // The user reported the "Open Camera" button did nothing — iOS has no public URL to launch
    // Camera.app, so it was a silent no-op. It is replaced by an on-screen instruction instead.
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();

    const openCamera = findButton(tree, /Open Camera/i);
    const cameraInstruction = hasText(tree, /Open the Camera app on this phone/i);

    expect(openCamera).toBeUndefined();
    expect(cameraInstruction).toBe(true);
  });

  it('should keep the paste-link fallback collapsed by default', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();

    const disclosure = findButton(tree, /Paste link instead/i);
    const linkShown = hasText(tree, /mode=syncdevices/);
    const copy = findButton(tree, /Copy link/i);

    expect(disclosure).toBeDefined();
    expect(linkShown).toBe(false);
    expect(copy).toBeUndefined();
  });

  it('should reveal the copyable link when the paste-link disclosure is expanded', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();
    const disclosure = findButton(tree, /Paste link instead/i);

    await act(async () => {
      disclosure?.props.onPress();
    });

    const linkShown = hasText(tree, /mode=syncdevices/);
    const copy = findButton(tree, /Copy link/i);

    expect(linkShown).toBe(true);
    expect(copy).toBeDefined();
  });

  it('should copy the link to the clipboard when Copy is pressed', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();
    const disclosure = findButton(tree, /Paste link instead/i);

    await act(async () => {
      disclosure?.props.onPress();
    });
    const copy = findButton(tree, /Copy link/i);

    await act(async () => {
      copy?.props.onPress();
    });

    expect(mockSetString).toHaveBeenCalledWith(DEEP_LINK);
  });

  it('should expose the paste-link disclosure as an expandable button (a11y)', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();
    const disclosure = findButton(tree, /Paste link instead/i);

    expect(disclosure?.props.accessibilityRole).toBe('button');
    expect(disclosure?.props.accessibilityState).toEqual({ expanded: false });

    await act(async () => {
      disclosure?.props.onPress();
    });

    const expanded = findButton(tree, /Paste link instead/i);

    expect(expanded?.props.accessibilityState).toEqual({ expanded: true });
  });

  it('should show the paired confirmation when the peer converges back', async () => {
    mockStartSyncDevicesServer.mockResolvedValue({
      host: '10.0.0.9',
      port: 6000,
      token: 'ptok',
      deepLink: DEEP_LINK,
      stop: mockStop,
    });

    const tree = await renderScreen();

    await act(async () => {
      serverCallbacks.onConverged?.();
    });

    const paired = hasText(tree, /^Paired$/i);
    const combinedData = hasText(tree, /hold the same combined data/i);

    expect(paired).toBe(true);
    expect(combinedData).toBe(true);
  });

  it('should surface a helpful error when the LAN server cannot start', async () => {
    mockStartSyncDevicesServer.mockRejectedValue(new Error('no native module'));

    const tree = await renderScreen();

    const errorShown = hasText(tree, /latest app build/i);

    expect(errorShown).toBe(true);
  });
});
