/**
 * WHICH BUNDLE IS THIS PHONE ACTUALLY RUNNING? — the identity every outbound sync request carries.
 *
 * WHY this exists: the desktop is the only place we can observe the phone from, and until now the
 * phone told it nothing about itself. Eight consecutive sync investigations stalled on the single
 * unanswerable question "is the phone on the OTA that contains the fix, or an older bundle?", because
 * the only evidence available was sync BEHAVIOUR — which is exactly the thing under suspicion.
 *
 * Every sync request now carries one compact {@link CLIENT_IDENTITY_HEADER} header, and the desktop
 * logs it once per pass (see `dunbar-desktop/lib/clientIdentity.js`). Three properties make this worth
 * a header on every request:
 *
 *   1. It is RETROACTIVE across the whole session — no one has to open the app and tap anything, the
 *      way an in-app Settings readout would require.
 *   2. It stays useful forever: every future sync bug report starts with "and the phone was on X".
 *   3. **Its ABSENCE is diagnostic.** Once a bundle that sends this header has shipped, a request that
 *      arrives WITHOUT it can only have come from a phone running an older bundle. That is the
 *      discriminator this investigation never had: silence is a positive result, not a dead end.
 *
 * Property 3 is why the value is attached at the transport layer rather than to one endpoint — the
 * conclusion "no header ⇒ old bundle" is only sound if EVERY request from a new bundle carries it.
 *
 * WEB/DESKTOP: `expo-updates` is meaningless in the Expo Web export the Electron shell embeds (its web
 * stub reports an empty runtime and no update id, which would read as a misleadingly blank OTA). We
 * report `p=web` and `ota=n/a` there instead, and never touch the module — the same "native-only module
 * is the guarded branch" rule the rest of the codebase follows.
 */

import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * The single header every sync request carries. One header rather than five: it rides on the digest
 * probe, the snapshot pull, the full-DB pull AND the multi-MB push, so compactness matters, and a
 * single value is also far easier to grep for (and to notice the absence of) in a desktop log.
 */
export const CLIENT_IDENTITY_HEADER = 'X-Dunbar-Client';

/** `ota=` value when `expo-updates` is disabled — Expo Go or a dev client, where `updateId` is null. */
export const OTA_DEVELOPMENT = 'dev';

/** `ota=` value when the running JS is the bundle baked into the native binary (no OTA applied). */
export const OTA_EMBEDDED = 'embedded';

/** `ota=` value on the web/Electron build, where there is no such thing as an OTA update. */
export const OTA_NOT_APPLICABLE = 'n/a';

/** The raw platform facts the header is rendered from. Separated so the rendering stays pure. */
export type ClientIdentityFacts = {
  /** `Platform.OS` — `ios` / `android` / `web`. */
  platform: string;
  /**
   * `expo.version` as declared by the JS bundle CURRENTLY RUNNING. On an OTA'd phone this comes from
   * the downloaded manifest, so it can legitimately differ from {@link runtimeVersion} (which is
   * frozen at the native build) — and that divergence is itself worth seeing in the log.
   */
  appVersion: string | null;
  /**
   * The native build number from the EMBEDDED `Info.plist` (`CFBundleVersion`) / Android
   * `versionCode`. Deliberately the embedded value, which "will never change for a given native
   * binary" — unlike `expoConfig.ios.buildNumber`, which an OTA manifest can rewrite. This is what
   * identifies the TestFlight build under the JS.
   */
  nativeBuild: string | null;
  /** `Updates.runtimeVersion` — the OTA compatibility key, frozen at the last native build. */
  runtimeVersion: string | null;
  /** `Updates.channel` — `production` for a release build; null on Expo Go / a dev client. */
  channel: string | null;
  /** `Updates.updateId` — the UUID of the running update, or null when no OTA is in play. */
  updateId: string | null;
  /** `Updates.isEmbeddedLaunch` — true when running the bundle baked into the binary. */
  isEmbeddedLaunch: boolean;
  /** `Updates.isEnabled` — false in Expo Go / a dev client, where the other fields are meaningless. */
  updatesEnabled: boolean;
};

/**
 * Strip anything that can't safely ride in an HTTP header value. Mandatory rather than defensive: the
 * `/sync-push` head is assembled by raw string concatenation onto a TCP socket
 * (`buildPushRequestHead`), so a stray CR/LF in any of these values would split the request head and
 * corrupt the push. Also drops `;` and `=` so a value can never forge an extra field.
 */
function sanitize(value: string): string {
  return value.replace(/[^\w.+\-:/ ]/g, '').trim();
}

/** Render one `key=value` field, or null when there's no value worth sending. */
function field(key: string, value: string | null | undefined): string | null {
  if (value == null) return null;
  const clean = sanitize(String(value));
  return clean === '' ? null : `${key}=${clean}`;
}

/**
 * Resolve the `ota=` field — the one the whole exercise exists for. The four outcomes are deliberately
 * distinct strings rather than a blank/absent field, because "blank" is what an old bundle looks like
 * and we must never be able to confuse the two:
 *
 *   - `n/a`      → web/Electron; OTAs don't exist here.
 *   - `dev`      → `expo-updates` disabled (Expo Go / dev client); `updateId` is null by design.
 *   - `embedded` → running the bundle baked into the native build. **No OTA has been applied.**
 *   - `<uuid>`   → the running update's id, which `eas update:view <group>` maps back to a group/commit.
 */
function otaField(facts: ClientIdentityFacts): string {
  if (facts.platform === 'web') return OTA_NOT_APPLICABLE;
  if (!facts.updatesEnabled) return OTA_DEVELOPMENT;
  if (facts.isEmbeddedLaunch) return OTA_EMBEDDED;
  const id = facts.updateId == null ? '' : sanitize(facts.updateId);
  return id === '' ? OTA_DEVELOPMENT : id;
}

/**
 * Render the facts into the compact header value, e.g.
 * `p=ios; app=1.3.1; build=37; rt=1.3.1; ch=production; ota=019fd3c1-95dd-7b00-bf16-9dc1733ecde4`.
 *
 * Pure, so every combination (embedded launch, OTA, dev client, web) is unit-testable without a device.
 * Empty/unknown fields are OMITTED rather than sent blank — except `p` and `ota`, which are ALWAYS
 * present so the desktop can rely on their presence and read a missing `ota` as a malformed header
 * rather than as "no update".
 */
export function formatClientIdentity(facts: ClientIdentityFacts): string {
  const fields = [
    field('p', facts.platform) ?? 'p=unknown',
    field('app', facts.appVersion),
    field('build', facts.nativeBuild),
    field('rt', facts.runtimeVersion),
    field('ch', facts.channel),
    `ota=${otaField(facts)}`,
  ];
  return fields.filter((f): f is string => f !== null).join('; ');
}

/** The embedded native build number: iOS `CFBundleVersion`, Android `versionCode`. Null when unknown. */
function readNativeBuild(): string | null {
  const platform = Constants.platform;
  const ios = platform?.ios?.buildNumber;
  if (typeof ios === 'string' && ios !== '') return ios;
  const android = platform?.android?.versionCode;
  if (typeof android === 'number') return String(android);
  return null;
}

/**
 * Read the live facts off the device. Never throws: an identity header is diagnostics, so a surprise
 * here must degrade to a less-informative header, never break a sync.
 *
 * `expo-updates` is lazily `require`d (the same pattern `db-handoff.ts` uses for `reloadAsync`) and
 * skipped entirely on web, so the web export never pulls it in and unit tests that don't care about
 * updates don't need to mock it.
 */
export function readClientIdentityFacts(): ClientIdentityFacts {
  const base: ClientIdentityFacts = {
    platform: Platform.OS,
    appVersion: Constants.expoConfig?.version ?? null,
    nativeBuild: readNativeBuild(),
    runtimeVersion: null,
    channel: null,
    updateId: null,
    isEmbeddedLaunch: false,
    updatesEnabled: false,
  };
  if (Platform.OS === 'web') return base;
  try {
    const Updates = require('expo-updates') as typeof import('expo-updates');
    return {
      ...base,
      runtimeVersion: Updates.runtimeVersion ?? null,
      channel: Updates.channel ?? null,
      updateId: Updates.updateId ?? null,
      isEmbeddedLaunch: Updates.isEmbeddedLaunch === true,
      updatesEnabled: Updates.isEnabled === true,
    };
  } catch {
    // expo-updates missing/unlinked — report what we do know rather than sending nothing.
    return base;
  }
}

/** Memoized header value. Every field is fixed for the life of the JS runtime, so read it once. */
let cached: string | null = null;

/** The header VALUE for this launch, computed once and reused. Never throws. */
export function clientIdentityValue(): string {
  if (cached === null) cached = formatClientIdentity(readClientIdentityFacts());
  return cached;
}

/**
 * The header object to spread into a `fetch` init, e.g.
 * `headers: { Accept: 'application/json', ...clientIdentityHeaders() }`.
 *
 * EMPTY ON WEB, and that is load-bearing rather than tidiness. `X-Dunbar-Client` is not a CORS
 * safelisted request header, so on web a `fetch` carrying it turns every cross-origin sync request
 * into a PREFLIGHTED one — the browser sends `OPTIONS` first, and the desktop's LAN server
 * (`dbServe.js`) answers 404 to anything that isn't one of its GET/POST routes, so the preflight fails
 * and the real request is never sent. The Electron app view runs this same shared code (`import.tsx`
 * calls `computeDeviceSync` against a phone's LAN server), so attaching it there would silently break
 * desktop-initiated sync. Nothing is lost: on web the value is only ever `ota=n/a`.
 */
export function clientIdentityHeaders(): Record<string, string> {
  if (Platform.OS === 'web') return {};
  return { [CLIENT_IDENTITY_HEADER]: clientIdentityValue() };
}

/** Drop the memo so a test can re-read the facts under a different mock. */
export function resetClientIdentityForTests(): void {
  cached = null;
}
