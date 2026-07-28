import Zeroconf from 'react-native-zeroconf';

import {
  type DiscoveredService,
  pickSyncService,
  SYNC_MDNS_PROTOCOL,
  SYNC_MDNS_SERVICE_TYPE,
} from './full-db-wire';

/**
 * LAN mDNS/Bonjour DISCOVERY (phone side) — the reachability fallback for "Sync devices".
 *
 * WHY: the QR/deep-link bakes in a single host chosen by the Mac's `detectLanIPv4()` (the FIRST
 * non-internal IPv4), which can be a VPN/Docker/`utun` address the phone can't route to — the cause of
 * the "Couldn't reach your other device" failure. When the direct pull to the QR host fails, the phone
 * browses for the Mac's `_dunbarsync._tcp` service and resolves its REAL address + port for THIS
 * session (matched by the one-time token in the TXT record), then retries the pull against it.
 *
 * NOT OTA-SAFE / native-only: browsing Bonjour needs `react-native-zeroconf` (a native module), so it
 * requires a custom dev client / EAS rebuild and iOS `NSBonjourServices` + `NSLocalNetworkUsageDescription`
 * (see app.json). The pure selection logic lives in `full-db-wire.ts` (unit-tested there); this file is
 * the thin native glue. Metro resolves the `.web.ts` sibling (a null stub) for the web/desktop bundle.
 */
export async function discoverSyncHost(opts: {
  token: string;
  timeoutMs?: number;
}): Promise<{ host: string; port: number } | null> {
  // Default browse budget widened from 5s → 8s: the prior 5s was too tight for browse + resolve on
  // iOS, so a real service often wasn't resolved before we gave up. JS-only (no native change).
  const timeoutMs = opts.timeoutMs ?? 8000;

  return new Promise((resolve) => {
    const found: DiscoveredService[] = [];
    let zeroconf: Zeroconf | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: { host: string; port: number } | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        zeroconf?.stop();
      } catch {
        // scan already stopped
      }
      try {
        zeroconf?.removeDeviceListeners();
      } catch {
        // listeners already removed
      }
      resolve(result);
    };

    try {
      zeroconf = new Zeroconf();
    } catch {
      // Native module missing (e.g. Expo Go / not rebuilt): degrade to "no discovery".
      resolve(null);
      return;
    }

    // Resolve as soon as a token-matched service appears; otherwise settle with the best match (or
    // null) at the timeout so a silent LAN can't hang the sync UI.
    timer = setTimeout(() => finish(pickSyncService(found, opts.token)), timeoutMs);

    zeroconf.on('resolved', (service: DiscoveredService) => {
      found.push(service);
      const match = pickSyncService(found, opts.token);
      if (match) finish(match);
    });
    zeroconf.on('error', () => {
      // Keep browsing until the timeout — a transient resolver error shouldn't abort discovery.
    });

    try {
      zeroconf.scan(SYNC_MDNS_SERVICE_TYPE, SYNC_MDNS_PROTOCOL, 'local.');
    } catch {
      finish(null);
    }
  });
}
