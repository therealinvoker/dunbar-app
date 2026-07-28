/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopNavBridge, requestOpenConnectSync, requestOpenSync } from './DesktopNavBridge';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  router: { navigate: (...args: unknown[]) => mockNavigate(...args) },
  usePathname: () => '/(tabs)/circles',
}));

// Keep the bridge test isolated from the repository/SQLite import chain that messages-handoff pulls
// in — the bridge only wires it up on web, which this native-target test never exercises.
jest.mock('@/lib/messages-handoff', () => ({
  importCsvText: jest.fn(() => Promise.resolve({ added: 0, updated: 0 })),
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

  it('should be a no-op requesting Sync devices on native (never touches the host counter)', () => {
    const w = window as unknown as { __dunbarSyncRequests?: number };
    delete w.__dunbarSyncRequests;

    requestOpenSync();

    const counter = w.__dunbarSyncRequests;

    expect(counter).toBeUndefined();
  });
});
