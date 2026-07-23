/**
 * Minimal ambient types for `react-native-zeroconf` (the package ships no `.d.ts`). Covers only the
 * surface `mdns-discovery.native.ts` uses to browse the desktop's `_dunbarsync._tcp` service. Extend
 * as needed if more of the API is adopted.
 */
declare module 'react-native-zeroconf' {
  /** A resolved service as delivered on the `resolved` event. */
  export type Service = {
    name?: string;
    fullName?: string;
    host?: string;
    port?: number;
    addresses?: string[];
    txt?: Record<string, unknown> | null;
  };

  export type ZeroconfEvent =
    | 'start'
    | 'stop'
    | 'found'
    | 'resolved'
    | 'update'
    | 'remove'
    | 'error';

  export default class Zeroconf {
    constructor();
    /** Begin browsing for a service type (e.g. `scan('dunbarsync', 'tcp', 'local.')`). */
    scan(type?: string, protocol?: string, domain?: string): void;
    /** Stop the current scan. */
    stop(): void;
    /** Subscribe to a lifecycle/discovery event. */
    on(event: ZeroconfEvent, callback: (...args: any[]) => void): void;
    /** Remove all registered listeners. */
    removeDeviceListeners(): void;
  }
}
