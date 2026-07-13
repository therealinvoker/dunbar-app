/** iOS OAuth client (native clients carry no secret — safe to ship). */
export const GOOGLE_IOS_CLIENT_ID =
  '532659159168-s1261p3t7ru929oa4j61lipau7te3nf6.apps.googleusercontent.com';

/** Reversed client id — the iOS URL scheme Google redirects back to. */
export const GOOGLE_REVERSED_CLIENT_ID =
  'com.googleusercontent.apps.532659159168-s1261p3t7ru929oa4j61lipau7te3nf6';

/** Read-only Google Calendar, for users who don't sync gcal to their phone. */
export const GOOGLE_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'];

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
  scopes: GOOGLE_CALENDAR_SCOPES,
};

export const GOOGLE_DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};
