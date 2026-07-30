import * as MailComposer from 'expo-mail-composer';
import { Linking, Platform } from 'react-native';

import { getSetting, getSettingSync, setSetting } from '@/data/repository';
import { bumpVersion } from '@/data/store';
import { buildMailtoUrl } from '@/lib/invite';

/**
 * Settings key holding the user's chosen email app (an {@link EmailClientId}).
 * Absent ⇒ "not yet chosen", which is what fires the one-time first-run picker
 * the very first time the app sends an email. Kept here (not in repository.ts)
 * to match the app's pattern of co-locating a setting key with the feature that
 * owns it (e.g. `RHYTHM_NUDGE_SETTING`, `ASSISTANT_INTRO_FLAG_KEY`).
 */
export const EMAIL_CLIENT_SETTING_KEY = 'preferred_email_client';

/** The email apps Dunbar can hand a compose off to. `apple` is the default. */
export type EmailClientId = 'apple' | 'gmail' | 'outlook' | 'spark' | 'yahoo' | 'proton';

/** Recipient + prefilled content for a single outgoing email. */
export type EmailComposeParams = {
  to: string;
  subject?: string;
  body?: string;
  /**
   * File URIs to attach. Honored ONLY on the Apple Mail / system composer path
   * (expo-mail-composer); custom-scheme deep links cannot carry attachments, so
   * they silently drop them (the message text still goes through).
   */
  attachments?: string[];
};

/**
 * How an email send resolved:
 *  - `sent` / `saved` — the Apple Mail composer reported a real send/draft.
 *  - `opened`         — a deep link / `mailto:` handoff launched successfully.
 *                       Third-party clients can't report a send, so a launched
 *                       handoff is the strongest signal we get (treated as a
 *                       reach-out, mirroring the existing `mailto:` tap path).
 *  - `cancelled`      — the composer opened and the user backed out.
 *  - `unavailable`    — nothing on the device could handle the email.
 */
export type EmailSendOutcome = 'sent' | 'saved' | 'opened' | 'cancelled' | 'unavailable';

export type EmailSendResult = { outcome: EmailSendOutcome; client: EmailClientId };

export type EmailClient = {
  id: EmailClientId;
  /** Display name shown in the picker. */
  name: string;
  /** One-line hint under the name in the picker. */
  hint: string;
  /**
   * Build the client's compose deep link, or `null` for Apple Mail which uses
   * the system composer (expo-mail-composer) and the standard `mailto:` handler
   * instead of a custom scheme.
   */
  buildUrl: ((params: EmailComposeParams) => string) | null;
};

const enc = encodeURIComponent;

/** `?to=&subject=&body=` (shared by Gmail / Outlook / Yahoo, which all use `to`). */
function toQuery({ to, subject = '', body = '' }: EmailComposeParams): string {
  return `to=${enc(to)}&subject=${enc(subject)}&body=${enc(body)}`;
}

/**
 * PURE: Gmail WEB compose URL (desktop). Opens Gmail's "compose new mail" in the
 * browser with the recipient + subject + body prefilled. Gmail names the subject
 * param `su` (not `subject`); `view=cm&fs=1` selects full-screen compose. Used on
 * web/desktop, where the desktop shell forwards this exact compose URL to the OS
 * default browser (see the desktop `mailCompose` allow-list).
 */
export function buildGmailComposeUrl({ to, subject = '', body = '' }: EmailComposeParams): string {
  return `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(to)}&su=${enc(subject)}&body=${enc(body)}`;
}

/**
 * PURE: Outlook WEB compose URL (desktop). Opens Outlook on the web with the
 * recipient + subject + body prefilled. We target the work/school host
 * (`outlook.office.com`); the personal host (`outlook.live.com`) accepts the same
 * `/mail/deeplink/compose` path and is allow-listed on the desktop side too, so a
 * signed-in personal account still lands on a compose window.
 */
export function buildOutlookComposeUrl({ to, subject = '', body = '' }: EmailComposeParams): string {
  return `https://outlook.office.com/mail/deeplink/compose?to=${enc(to)}&subject=${enc(subject)}&body=${enc(body)}`;
}

/**
 * The curated client list, in picker order (Apple Mail first / default). Each
 * non-Apple entry maps to its verified iOS compose deep link. We deliberately do
 * NOT gate this list on `canOpenURL`: none of these schemes are declared in
 * `LSApplicationQueriesSchemes` (declaring them is a native change), so
 * `canOpenURL` would report `false` for every one. We present them all and rely
 * on `Linking.openURL` (which does NOT require the whitelist), catching a reject
 * to fall back to `mailto:` / the system composer.
 */
export const EMAIL_CLIENTS: readonly EmailClient[] = [
  {
    id: 'apple',
    name: 'Apple Mail',
    hint: 'The built-in iOS Mail composer',
    buildUrl: null,
  },
  {
    id: 'gmail',
    name: 'Gmail',
    hint: 'Open Gmail to compose',
    buildUrl: (p) => `googlegmail://co?${toQuery(p)}`,
  },
  {
    id: 'outlook',
    name: 'Outlook',
    hint: 'Open Microsoft Outlook to compose',
    buildUrl: (p) => `ms-outlook://compose?${toQuery(p)}`,
  },
  {
    id: 'spark',
    name: 'Spark',
    hint: 'Open Readdle Spark to compose',
    // Spark renames `to` → `recipient`.
    buildUrl: ({ to, subject = '', body = '' }) =>
      `readdle-spark://compose?recipient=${enc(to)}&subject=${enc(subject)}&body=${enc(body)}`,
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    hint: 'Open Yahoo Mail to compose',
    // Yahoo inserts an extra `mail` path segment before `compose`.
    buildUrl: (p) => `ymail://mail/compose?${toQuery(p)}`,
  },
  {
    id: 'proton',
    name: 'Proton Mail',
    hint: 'Open Proton Mail to compose',
    // Proton takes the recipient in a `mailto:` sub-path. Prefill of subject/body
    // is unreliable across Proton versions (per ProtonMail/ios-mail#27), but this
    // reliably routes to the Proton app; an openURL reject falls back to mailto:.
    buildUrl: ({ to, subject = '', body = '' }) =>
      `protonmail://mailto:${enc(to)}?subject=${enc(subject)}&body=${enc(body)}`,
  },
];

/**
 * The DESKTOP (web) email clients, in picker order. Only three make sense in a
 * browser: Apple Mail (via the system `mailto:` handler, which the desktop
 * preload forwards to the OS default mail app) and Gmail / Outlook as WEB-COMPOSE
 * targets that open in the user's default browser. The iOS app deep links
 * (`googlegmail://`, `ms-outlook://`, …) that fill the native {@link EMAIL_CLIENTS}
 * list mean nothing on desktop, so they're intentionally excluded here.
 */
export const WEB_EMAIL_CLIENTS: readonly EmailClient[] = [
  {
    id: 'apple',
    name: 'Apple Mail',
    hint: 'Open your default mail app',
    buildUrl: null,
  },
  {
    id: 'gmail',
    name: 'Gmail',
    hint: 'Compose in your browser',
    buildUrl: buildGmailComposeUrl,
  },
  {
    id: 'outlook',
    name: 'Outlook',
    hint: 'Compose in your browser',
    buildUrl: buildOutlookComposeUrl,
  },
];

/** The client list to present + resolve against for the current platform. */
export function emailClientsForPlatform(): readonly EmailClient[] {
  return Platform.OS === 'web' ? WEB_EMAIL_CLIENTS : EMAIL_CLIENTS;
}

const CLIENT_IDS = new Set<EmailClientId>(EMAIL_CLIENTS.map((c) => c.id));

/** Narrow a stored/raw string to a valid {@link EmailClientId}, else undefined. */
export function parseEmailClientId(value: string | undefined | null): EmailClientId | undefined {
  return value != null && CLIENT_IDS.has(value as EmailClientId)
    ? (value as EmailClientId)
    : undefined;
}

/** Look up a client's registry entry (defaults to Apple Mail for unknown ids). */
export function emailClientById(id: EmailClientId | undefined): EmailClient {
  return EMAIL_CLIENTS.find((c) => c.id === id) ?? EMAIL_CLIENTS[0];
}

/** Async read of the chosen client (undefined ⇒ not yet chosen). */
export async function getPreferredEmailClient(): Promise<EmailClientId | undefined> {
  return parseEmailClientId(await getSetting(EMAIL_CLIENT_SETTING_KEY));
}

/**
 * Synchronous read of the chosen client — used on the send path so the "already
 * chosen?" check can't go stale between the members of a batch send (a closed-
 * over reactive value would still read `undefined` for later members).
 */
export function getPreferredEmailClientSync(): EmailClientId | undefined {
  return parseEmailClientId(getSettingSync(EMAIL_CLIENT_SETTING_KEY));
}

/** Persist the chosen client and nudge reactive readers (Settings row, gating). */
export async function setPreferredEmailClient(id: EmailClientId): Promise<void> {
  await setSetting(EMAIL_CLIENT_SETTING_KEY, id);
  bumpVersion();
}

/** Whether an outcome should log a reach-out touchpoint / count as "sent". */
export function emailOutcomeCountsAsSent(outcome: EmailSendOutcome): boolean {
  return outcome === 'sent' || outcome === 'saved' || outcome === 'opened';
}

/**
 * Compose through Apple Mail / the system: prefer expo-mail-composer (already in
 * the native build, gives a real SENT/SAVED status + attachment support), and
 * degrade to a `mailto:` handoff when the composer isn't available (Simulator /
 * web). If the user has set a different default mail handler in iOS Settings,
 * `mailto:` opens that instead — which is fine.
 */
async function composeViaSystem(params: EmailComposeParams): Promise<EmailSendResult> {
  // On web/desktop expo-mail-composer can't present a real composer: its
  // `isAvailableAsync()` still returns true (any browser) and `composeAsync`
  // only no-ops through `window.open`, reporting an UNDETERMINED status we'd
  // treat as `cancelled` — so we'd never fall through to a usable handoff. Open
  // the standard `mailto:` directly instead; the desktop preload allow-lists and
  // forwards it, exactly like the conversation deep-link tap path.
  if (Platform.OS === 'web') {
    const url = buildMailtoUrl(params.to, params.subject ?? '', params.body ?? '');
    const opened = await Linking.openURL(url)
      .then(() => true)
      .catch(() => false);
    return { outcome: opened ? 'opened' : 'unavailable', client: 'apple' };
  }
  const available = await MailComposer.isAvailableAsync().catch(() => false);
  if (available) {
    const { status } = await MailComposer.composeAsync({
      recipients: params.to ? [params.to] : [],
      subject: params.subject,
      body: params.body,
      attachments: params.attachments,
    }).catch(() => ({ status: MailComposer.MailComposerStatus.CANCELLED }));
    if (status === MailComposer.MailComposerStatus.SENT) return { outcome: 'sent', client: 'apple' };
    if (status === MailComposer.MailComposerStatus.SAVED) return { outcome: 'saved', client: 'apple' };
    return { outcome: 'cancelled', client: 'apple' };
  }
  const url = buildMailtoUrl(params.to, params.subject ?? '', params.body ?? '');
  const opened = await Linking.openURL(url)
    .then(() => true)
    .catch(() => false);
  return { outcome: opened ? 'opened' : 'unavailable', client: 'apple' };
}

/**
 * Send an email through the user's chosen client, resolving the client against
 * the CURRENT platform's list ({@link emailClientsForPlatform}):
 *
 *  - Native: Apple Mail (default) → {@link composeViaSystem}; every other client
 *    is an iOS compose deep link.
 *  - Web/desktop: Apple Mail → the system `mailto:` handoff (forwarded by the
 *    desktop preload to the OS default mail app); Gmail / Outlook → their
 *    WEB-COMPOSE URL ({@link buildGmailComposeUrl} / {@link buildOutlookComposeUrl}),
 *    which the desktop shell opens in the default browser.
 *
 * A chosen id that isn't in the current platform's list (e.g. a `spark`
 * preference synced from the phone, opened on desktop) degrades to Apple Mail.
 * If `Linking.openURL` rejects (app not installed / scheme unhandled) we fall back
 * to the system `mailto:` composer so email ALWAYS works. `options.client` lets a
 * caller pass an already-resolved choice (e.g. right after the first-run pick);
 * otherwise the stored preference is read synchronously, defaulting to Apple Mail.
 */
export async function sendEmailViaPreferredClient(
  params: EmailComposeParams,
  options: { client?: EmailClientId } = {},
): Promise<EmailSendResult> {
  const id = options.client ?? getPreferredEmailClientSync() ?? 'apple';
  const clients = emailClientsForPlatform();
  const client = clients.find((c) => c.id === id) ?? clients[0];

  if (!client.buildUrl) return composeViaSystem(params);

  const url = client.buildUrl(params);
  const opened = await Linking.openURL(url)
    .then(() => true)
    .catch(() => false);
  if (opened) return { outcome: 'opened', client: client.id };

  // Chosen client isn't installed / couldn't open — never leave the user stuck.
  return composeViaSystem(params);
}
