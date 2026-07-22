/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopNavBridge, requestOpenConnectSync } from './DesktopNavBridge';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  router: { navigate: (...args: unknown[]) => mockNavigate(...args) },
  usePathname: () => '/(tabs)/circles',
}));

describe('DesktopNavBridge', () => {
  it('should render nothing on native (no-op bridge)', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<DesktopNavBridge />);
    });

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('should not navigate on native (web-only listener never attaches)', () => {
    act(() => {
      TestRenderer.create(<DesktopNavBridge />);
    });

    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('should be a no-op requesting Connect & Sync on native (never touches the host counter)', () => {
    const w = window as unknown as { __dunbarConnectSyncRequests?: number };
    delete w.__dunbarConnectSyncRequests;

    requestOpenConnectSync();

    const counter = w.__dunbarConnectSyncRequests;

    expect(counter).toBeUndefined();
  });
});
