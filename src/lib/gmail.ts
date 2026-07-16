/** iOS OAuth client (native clients carry no secret — safe to ship). */
export const GOOGLE_IOS_CLIENT_ID =
  '532659159168-s1261p3t7ru929oa4j61lipau7te3nf6.apps.googleusercontent.com';

/** Reversed client id — the iOS URL scheme Google redirects back to. */
export const GOOGLE_REVERSED_CLIENT_ID =
  'com.googleusercontent.apps.532659159168-s1261p3t7ru929oa4j61lipau7te3nf6';

/** Read-only Google Calendar, for users who don't sync gcal to their phone. */
export const GOOGLE_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'];

/**
 * REMINDER: This MUST stay `false` until BOTH are true:
 *   (a) Google verification review of this OAuth client is complete, AND
 *   (b) the `openid` + `https://www.googleapis.com/auth/userinfo.profile` scopes
 *       have been added to the OAuth consent screen in Google Cloud Console.
 * Requesting a scope that isn't yet on the consent screen can break the live
 * calendar-connect consent for ALL users, so the extra scopes below are NOT
 * requested while this is `false` (the requested scope set is then byte-for-byte
 * identical to calendar-only). Flip to `true` via OTA only after (a) AND (b).
 * See roadmap.md → "Auto-fill the user's own display name from their Google
 * profile" for the exact post-review steps.
 */
export const GOOGLE_PROFILE_AUTONAME_ENABLED = false;

/**
 * Extra scopes that let us read the user's OWN display name via the userinfo
 * endpoint. Appended to the Calendar request ONLY when the auto-name flag is on
 * (see `GOOGLE_PROFILE_AUTONAME_ENABLED`). `email` is intentionally omitted — it
 * carries no name and we already capture the address as the primary calendar id.
 */
export const GOOGLE_PROFILE_SCOPES = ['openid', 'https://www.googleapis.com/auth/userinfo.profile'];

/**
 * A Google OAuth iOS client + the exact scope set it requests. The consent
 * screen asks for only what the feature needs (Calendar → calendar.readonly).
 */
export type GoogleClient = {
  clientId: string;
  /** Reversed client id — the iOS URL scheme Google redirects back to. */
  reversedClientId: string;
  scopes: string[];
};

/**
 * Calendar connector — requests read-only Calendar access only.
 *
 * TODO: create a dedicated "Dunbar Calendar" iOS OAuth client in Google Cloud
 * Console (authorized for calendar.readonly only) and paste its id + reversed id
 * below, then add the reversed id to ios.infoPlist.CFBundleURLTypes in app.json.
 * Until then we reuse the existing client (which already has both scopes
 * registered) but request *only* the calendar scope, so the consent screen still
 * shows calendar access alone and no app.json change is needed yet.
 */
export const GOOGLE_CALENDAR_CLIENT: GoogleClient = {
  clientId: GOOGLE_IOS_CLIENT_ID,
  reversedClientId: GOOGLE_REVERSED_CLIENT_ID,
  // When the auto-name flag is OFF (the ship-time default) this is exactly
  // `GOOGLE_CALENDAR_SCOPES` — no profile scope is requested, zero consent-screen
  // change, zero review risk. It only widens to include the profile scopes once
  // the flag is flipped (post-review, after the scopes are added in the console).
  scopes: GOOGLE_PROFILE_AUTONAME_ENABLED
    ? [...GOOGLE_CALENDAR_SCOPES, ...GOOGLE_PROFILE_SCOPES]
    : GOOGLE_CALENDAR_SCOPES,
};

export const GOOGLE_DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};
