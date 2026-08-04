import type { FullDbServerHandle, PushResult } from './full-db-server.native';

/**
 * Web/desktop stub for the native LAN server. The desktop (Electron) owns its own DB and serves it
 * from the main process (`dunbar-desktop/lib/dbServe.js`), so the RN-web bundle never needs — and must
 * not pull in — `react-native-tcp-socket`/`expo-network`. Metro resolves this `.web.ts` over the
 * `.native.ts` sibling for the web target.
 */

export type { FullDbServerHandle, PushResult };

export async function resolveLanHost(): Promise<string | null> {
  return null;
}

export function startFullDbServer(): Promise<FullDbServerHandle> {
  throw new Error(
    'Serving the DB over the LAN is a native-only capability (needs react-native-tcp-socket + a dev ' +
      'client). On desktop the Electron shell serves its own database instead.',
  );
}

export function pushFullDb(): Promise<PushResult> {
  throw new Error(
    'Pushing the DB over the LAN is a native-only capability (needs react-native-tcp-socket). On ' +
      'desktop the Electron shell converges its own database instead.',
  );
}
