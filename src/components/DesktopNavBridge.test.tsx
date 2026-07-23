/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopNavBridge } from './DesktopNavBridge';

// Spy expo-router navigation and drive the reported pathname per test.
const mockNavigate = jest.fn();
let mockPathname = '/(tabs)/circles';
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
  usePathname: () => mockPathname,
}));

// The desktop Electron shell (dunbar-desktop) drives navigation by dispatching a
// `dunbar:navigate` CustomEvent into this guest webview and polls
// `window.__dunbarPathname` to highlight the active sidenav tab. The bridge is
// the app-side half of that contract — web/desktop only, a no-op on native.
describe('DesktopNavBridge', () => {
  const ORIGINAL_OS = Platform.OS;
  let renderer: TestRenderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    mockNavigate.mockClear();
    mockPathname = '/(tabs)/circles';
    delete (window as unknown as { __dunbarPathname?: string }).__dunbarPathname;
  });

  // Always unmount so the web `window` listener is removed between tests (jsdom's
  // window persists across tests in a file — a leaked listener would fire later).
  afterEach(() => {
    if (renderer) act(() => renderer!.unmount());
    renderer = null;
    Platform.OS = ORIGINAL_OS;
  });

  const mount = () => {
    act(() => {
      renderer = TestRenderer.create(<DesktopNavBridge />);
    });
  };

  const dispatchNavigate = (detail: unknown) => {
    act(() => {
      window.dispatchEvent(new CustomEvent('dunbar:navigate', { detail }));
    });
  };

  it('should forward a shell dunbar:navigate event to expo-router on desktop (web)', () => {
    Platform.OS = 'web';
    mount();

    dispatchNavigate('/(tabs)/insights');

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/insights');
  });

  it('should publish the current route on window.__dunbarPathname for tab highlighting', () => {
    Platform.OS = 'web';
    mockPathname = '/(tabs)/today';

    mount();

    const published = (window as unknown as { __dunbarPathname?: string }).__dunbarPathname;

    expect(published).toBe('/(tabs)/today');
  });

  it('should ignore navigate events with a non-string or empty route', () => {
    Platform.OS = 'web';
    mount();

    dispatchNavigate('');
    dispatchNavigate(undefined);

    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('should be a no-op on native (no listener, no published pathname)', () => {
    Platform.OS = 'ios';
    mount();

    dispatchNavigate('/(tabs)/insights');
    const published = (window as unknown as { __dunbarPathname?: string }).__dunbarPathname;

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(published).toBeUndefined();
  });

  it('should stop forwarding after unmount (listener cleaned up)', () => {
    Platform.OS = 'web';
    mount();

    act(() => renderer!.unmount());
    renderer = null;
    dispatchNavigate('/(tabs)/settings');

    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
