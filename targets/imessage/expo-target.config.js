/**
 * `@bacons/apple-targets` config for the Dunbar iMessage app extension.
 *
 * v1 is an IDENTITY-FREE Conversation Starter picker: it appears in the Messages
 * "+" drawer as "Dunbar" and inserts a chosen starter into the compose field. It
 * does NOT mint links, know the recipient, or touch the friend-update backend, so
 * it needs no network and (for starters) no App Group — the starter data is
 * bundled as a build-time JSON resource (`ConversationStarters.json`, generated
 * from `src/lib/conversation-starters.ts`).
 *
 * The App Group entitlement is still declared to match the app + Share extension
 * and to leave the door open for the future friend-update flow (see the tech
 * spec), but v1 reads nothing from it.
 *
 * NOTE: the Xcode target name is `DunbarMessages` (NOT `Dunbar`) — a target named
 * the same as the app caused the Share-extension provisioning collision
 * (commit 26ee0c1). The drawer label ("Dunbar") comes from `displayName`.
 */
module.exports = {
  type: 'imessage',
  name: 'DunbarMessages',
  displayName: 'Dunbar',
  bundleIdentifier: '.imessage',
  frameworks: ['Messages', 'SwiftUI'],
  // Match the app's expo-build-properties ios.deploymentTarget (app.json).
  deploymentTarget: '16.4',
  entitlements: {
    'com.apple.security.application-groups': ['group.com.dunbarapp.mobile'],
  },
};
