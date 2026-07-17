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
 * No App Group entitlement: v1 reads only the bundled JSON, so it needs no
 * shared container. Declaring `group.com.dunbarapp.mobile` here would force the
 * `com.dunbarapp.mobile.imessage` App ID through the same manual App-Group
 * provisioning step that stalled the Share-extension builds, for zero v1 benefit.
 * Re-add it here (and assign the group to this App ID in the developer portal)
 * only when the future friend-update contact-snapshot picker is built.
 *
 * NOTE: the Xcode target name is `DunbarMessages` (NOT `Dunbar`) — a target named
 * the same as the app caused the Share-extension provisioning collision
 * (commit 26ee0c1). The drawer label ("Dunbar") comes from `displayName`.
 *
 * App icon: there is intentionally NO `icon` field. iMessage app icons are a
 * special NON-SQUARE (4:3) set, but `@bacons/apple-targets`' `icon:` field only
 * generates a square `AppIcon.appiconset`, which fails App Store validation
 * ("Missing App Icon … must be 134x100 …"). Instead the full 4:3 Messages icon
 * set is committed at `Assets.xcassets/iMessage App Icon.stickersiconset` — the
 * plugin unconditionally sets `ASSETCATALOG_COMPILER_APPICON_NAME = "iMessage App
 * Icon"` for imessage targets and syncs this folder into the target (file-system
 * group), so the catalog is compiled and picked up automatically.
 *
 * The catalog MUST use the `.stickersiconset` extension, NOT `.appiconset`. Per
 * Apple's "Messages Extension Icon Type" asset-catalog reference, a Messages
 * app icon lives in a `.stickersiconset`. With `.appiconset`, `actool` treats it
 * as a regular iOS app icon set (demanding 60x60/76x76/1024x1024 square icons),
 * ignores the 4:3 Messages sizes as "unassigned children", and never injects the
 * `MSMessagesExtensionStoreIconName` key — which is exactly the App Store
 * validation failure this set fixes. Verified with `xcrun actool … --app-icon
 * "iMessage App Icon"`: `.stickersiconset` compiles clean and emits the key.
 */
module.exports = {
  type: 'imessage',
  name: 'DunbarMessages',
  displayName: 'Dunbar',
  bundleIdentifier: '.imessage',
  frameworks: ['Messages', 'SwiftUI'],
  // Match the app's expo-build-properties ios.deploymentTarget (app.json).
  deploymentTarget: '16.4',
};
