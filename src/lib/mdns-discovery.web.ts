/**
 * Web/desktop stub for LAN mDNS discovery. Browsing Bonjour needs the native `react-native-zeroconf`
 * module, which must never enter the RN-web / Electron bundle; the desktop resolves peers over Node
 * instead. Metro resolves this `.web.ts` over the `.native.ts` sibling for the web target, so the
 * discovery fallback is simply a no-op there.
 */
export async function discoverSyncHost(_opts: {
  token: string;
  timeoutMs?: number;
}): Promise<{ host: string; port: number } | null> {
  return null;
}
