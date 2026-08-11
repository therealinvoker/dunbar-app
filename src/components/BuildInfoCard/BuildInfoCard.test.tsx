/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BuildInfoCard } from './BuildInfoCard';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the card
// renders in isolation. `jest.mock` is hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Pin the native app version + build so the App version row is deterministic.
// `getDisplayVersion` reads `Constants.expoConfig?.version`; `update-info` reads
// the build number from `expoConfig.ios.buildNumber`.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.3.1', ios: { buildNumber: '42' } } },
}));

// `expo-updates` accessors are driven per-test through these mock-prefixed lets.
// Getters keep the reads lazy so there is no temporal-dead-zone issue when the
// mock factory is hoisted above these declarations.
let mockUpdateId: string | null = null;
let mockChannel: string | null = null;
let mockRuntimeVersion: string | null = null;
let mockCreatedAt: Date | null = null;
let mockIsEmbeddedLaunch = true;
let mockEmergencyLaunchReason: string | null = null;
jest.mock('expo-updates', () => ({
  get updateId() {
    return mockUpdateId;
  },
  get channel() {
    return mockChannel;
  },
  get runtimeVersion() {
    return mockRuntimeVersion;
  },
  get createdAt() {
    return mockCreatedAt;
  },
  get isEmbeddedLaunch() {
    return mockIsEmbeddedLaunch;
  },
  get emergencyLaunchReason() {
    return mockEmergencyLaunchReason;
  },
}));

// Long-press copy goes through expo-clipboard; capture the write.
const mockSetStringAsync = jest.fn((..._args: unknown[]) => Promise.resolve(true));
jest.mock('expo-clipboard', () => ({
  setStringAsync: (...args: unknown[]) => mockSetStringAsync(...args),
}));

// Capture the confirmation toast raised after a successful copy.
const mockShowSuccessToast = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (...args: unknown[]) => mockShowSuccessToast(...args),
}));

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<BuildInfoCard />);
  });
  return tree;
}

/** Find text nodes whose (string) children contain `substr`. */
const textIncludes = (tree: TestRenderer.ReactTestRenderer, substr: string): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => typeof n.props.children === 'string' && n.props.children.includes(substr),
  );

const buttonByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

describe('BuildInfoCard', () => {
  beforeEach(() => {
    mockUpdateId = null;
    mockChannel = null;
    mockRuntimeVersion = null;
    mockCreatedAt = null;
    mockIsEmbeddedLaunch = true;
    mockEmergencyLaunchReason = null;
    mockSetStringAsync.mockClear();
    mockShowSuccessToast.mockClear();
  });

  it('should render the applied Update ID when an OTA update is running', () => {
    mockUpdateId = 'a1b2c3d4-0000-4444-8888-ffffffffffff';
    mockIsEmbeddedLaunch = false;

    const tree = render();

    const id = textIncludes(tree, 'a1b2c3d4-0000-4444-8888-ffffffffffff');
    const source = textIncludes(tree, 'OTA update');

    expect(id.length).toBeGreaterThan(0);
    expect(source.length).toBeGreaterThan(0);
  });

  it('should fall back to the embedded / no-OTA note when there is no update ID', () => {
    mockUpdateId = null;
    mockIsEmbeddedLaunch = true;

    const tree = render();

    const embedded = textIncludes(tree, 'Embedded (no OTA)');
    const source = textIncludes(tree, 'Embedded build');

    expect(embedded.length).toBeGreaterThan(0);
    expect(source.length).toBeGreaterThan(0);
  });

  it('should surface the channel, runtime version and formatted created date', () => {
    mockChannel = 'production';
    mockRuntimeVersion = '1.3.1';
    mockCreatedAt = new Date('2026-08-11T18:54:00.000Z');

    const tree = render();

    const channel = textIncludes(tree, 'production');
    const runtime = textIncludes(tree, '1.3.1');
    // Formatted via toLocaleString(), so assert on the year rather than an exact,
    // locale-dependent string.
    const created = textIncludes(tree, '2026');

    expect(channel.length).toBeGreaterThan(0);
    expect(runtime.length).toBeGreaterThan(0);
    expect(created.length).toBeGreaterThan(0);
  });

  it('should show a Development channel fallback when no channel is set (dev / Expo Go)', () => {
    mockChannel = null;

    const tree = render();

    const dev = textIncludes(tree, 'Development');

    expect(dev.length).toBeGreaterThan(0);
  });

  it('should render the native app version with its build number', () => {
    const tree = render();

    const version = textIncludes(tree, '1.3.1 (42)');

    expect(version.length).toBeGreaterThan(0);
  });

  it('should surface a rollback reason only when an emergency launch occurred', () => {
    mockEmergencyLaunchReason = 'Update was corrupted';

    const tree = render();

    const rollback = textIncludes(tree, 'Update was corrupted');

    expect(rollback.length).toBeGreaterThan(0);
  });

  it('should not surface a rollback row on a healthy launch', () => {
    mockEmergencyLaunchReason = null;

    const tree = render();

    const rollback = textIncludes(tree, 'Rolled back');

    expect(rollback).toHaveLength(0);
  });

  // a11y: with react-test-renderer (no DOM/jsdom) accessibility is asserted on
  // the rendered accessibility props rather than with jest-axe, which is a
  // web-only tool that cannot inspect React Native's tree.
  it('should expose the Update ID as an accessible copy button when an OTA update is running', () => {
    mockUpdateId = 'a1b2c3d4-0000-4444-8888-ffffffffffff';
    mockIsEmbeddedLaunch = false;

    const tree = render();

    const [copyBtn] = buttonByLabel(tree, 'Update ID — long press to copy');

    expect(copyBtn.props.accessibilityRole).toBe('button');
    expect(typeof copyBtn.props.accessibilityHint).toBe('string');
  });

  it('should not expose a copy button for the embedded bundle (nothing to copy)', () => {
    mockUpdateId = null;

    const tree = render();

    const buttons = buttonByLabel(tree, 'Update ID — long press to copy');

    expect(buttons).toHaveLength(0);
  });

  it('should copy the update ID and confirm with a toast on long-press', () => {
    mockUpdateId = 'a1b2c3d4-0000-4444-8888-ffffffffffff';
    mockIsEmbeddedLaunch = false;

    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Update ID — long press to copy')[0].props.onLongPress();
    });

    expect(mockSetStringAsync).toHaveBeenCalledWith('a1b2c3d4-0000-4444-8888-ffffffffffff');
    expect(mockShowSuccessToast).toHaveBeenCalledWith('Update ID copied');
  });
});
