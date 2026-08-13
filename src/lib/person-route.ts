/**
 * The route to open a person's detail card, matching the presentation the user is CURRENTLY in.
 *
 * On desktop the friend drawer is presented as a TRANSPARENT `/person-overlay/<id>` route fronted over
 * the Assistant chrome; the Electron shell keeps the app <webview> lifted only while the guest route
 * matches `/person-overlay` (see `openAssistantFrontedRoute` / `frontPersonOverlay` in
 * dunbar-desktop/renderer/renderer.js). So a link tapped FROM WITHIN an overlay — e.g. a linked family
 * member's name in Jon's drawer — must STAY on the overlay route: pushing the opaque `/person/<id>`
 * route makes the shell's watcher see the route "leave" `/person-overlay` and lower the drawer, so
 * nothing appears to happen. Staying on `/person-overlay/<id>` keeps the webview fronted and renders
 * the next person's drawer transparently over the current one.
 *
 * Everywhere else (native, and the in-app opaque person page) keeps the normal `/person/<id>` route,
 * so mobile behavior is unchanged. Detection is purely the current pathname, so this is a small pure
 * function that unit-tests without a router.
 *
 * @param personId       the target person's id
 * @param currentPathname the route the tap originates from (expo-router `usePathname()`)
 */
export function personDetailHref(
  personId: string,
  currentPathname: string | null | undefined,
): string {
  const inOverlay =
    typeof currentPathname === 'string' && currentPathname.startsWith('/person-overlay');
  return `${inOverlay ? '/person-overlay' : '/person'}/${personId}`;
}
