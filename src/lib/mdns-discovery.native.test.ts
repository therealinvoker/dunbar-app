/// <reference types="jest" />
// Native mDNS discovery glue — thin wrapper over react-native-zeroconf. The pure host/token selection
// lives in full-db-wire.ts (tested there); here we mock the zeroconf module and drive its `resolved`
// event to prove discoverSyncHost resolves the token-matched host, times out to null, cleans up the
// scan, and never throws when the native module is unavailable.
//
// NOTE: names referenced inside the jest.mock factory must be prefixed with `mock` (babel-jest-hoist).
import { discoverSyncHost } from './mdns-discovery.native';

const mockListeners: Record<string, (...args: unknown[]) => void> = {};
const mockZeroconf = {
  scan: jest.fn(),
  stop: jest.fn(),
  removeDeviceListeners: jest.fn(),
  on: jest.fn((event: string, cb: (...args: unknown[]) => void) => {
    mockListeners[event] = cb;
  }),
};
let mockConstruct: () => void = () => {};

jest.mock('react-native-zeroconf', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => {
    mockConstruct();
    return mockZeroconf;
  }),
}));

describe('mdns-discovery.native', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    for (const key of Object.keys(mockListeners)) delete mockListeners[key];
    mockZeroconf.scan.mockClear();
    mockZeroconf.stop.mockClear();
    mockZeroconf.removeDeviceListeners.mockClear();
    mockZeroconf.on.mockClear();
    mockConstruct = () => {};
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should resolve the token-matched host+port as soon as it is discovered, then stop scanning', async () => {
    const promise = discoverSyncHost({ token: 'live', timeoutMs: 5000 });

    expect(mockZeroconf.scan).toHaveBeenCalledWith('dunbarsync', 'tcp', 'local.');

    // A foreign advertisement (wrong token) must NOT satisfy discovery…
    mockListeners.resolved({ host: 'other.local', addresses: ['10.9.9.9'], port: 1111, txt: { token: 'stale' } });
    // …the live session's service does.
    mockListeners.resolved({ host: 'mac.local', addresses: ['192.168.1.20'], port: 5051, txt: { token: 'live' } });

    const result = await promise;

    expect(result).toEqual({ host: '192.168.1.20', port: 5051 });
    expect(mockZeroconf.stop).toHaveBeenCalledTimes(1);
    expect(mockZeroconf.removeDeviceListeners).toHaveBeenCalledTimes(1);
  });

  it('should resolve null when no matching service appears before the timeout', async () => {
    const promise = discoverSyncHost({ token: 'wanted', timeoutMs: 3000 });

    mockListeners.resolved({ host: 'mac.local', addresses: ['192.168.1.20'], port: 5051, txt: { token: 'other' } });
    jest.advanceTimersByTime(3000);

    const result = await promise;

    expect(result).toBeNull();
    expect(mockZeroconf.stop).toHaveBeenCalled();
  });

  it('should resolve null (never throw) when the native module cannot be constructed', async () => {
    mockConstruct = () => {
      throw new Error('Zeroconf native module not linked');
    };

    const result = await discoverSyncHost({ token: 'live', timeoutMs: 3000 });

    expect(result).toBeNull();
  });
});
