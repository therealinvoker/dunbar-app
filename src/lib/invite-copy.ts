/**
 * Pure, platform-free invite copy. Kept free of any `react-native` import so it
 * can be bundled at build time (e.g. by `scripts/generate-imessage-starters.mjs`
 * via esbuild `platform: 'node'`) as well as imported by the RN app.
 *
 * `src/lib/invite.ts` re-exports everything here, so app-side importers keep
 * using `@/lib/invite` unchanged — this module is the single source of truth for
 * the invite strings.
 */

/**
 * Public invite link. This is the current TestFlight public beta link.
 * TODO: swap for the App Store URL at launch.
 */
export const INVITE_URL = 'https://testflight.apple.com/join/URJj1Fem';

/** Subject line used for an email invite. */
export const INVITE_SUBJECT = "Thought of you — a little app that's helped me stay in touch";

/**
 * A sincere, first-person invite note. `link` is the referral-tagged invite URL
 * (see {@link buildInviteUrl}).
 */
export function inviteMessage(link: string): string {
  return `I've been using Dunbar to stay close to the people who matter to me — it gently reminds me to reach out so friendships don't drift. Thought of you. Here's the app: ${link}`;
}

/**
 * Append the sender's anonymous id as a `ref` query param so invite links can
 * later be attributed to who shared them.
 *
 * NOTE: this only *tags* the link. Redeeming `ref` for true "a friend joined"
 * attribution requires a future backend that records installs/opens against the
 * ref — the app can't observe the invitee installing on its own.
 */
export function buildInviteUrl(ref: string): string {
  return `${INVITE_URL}?ref=${encodeURIComponent(ref)}`;
}
