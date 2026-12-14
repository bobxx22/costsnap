/**
 * Android opens the app with a share intent ("Share to CostSnap") or a deep link. Share intents carry no route,
 * so anything that is not one of the app's own entry paths starts at Home; the shared file is picked up there.
 * The screens in the middle of a proof (reading, review, match, result) are never opened from outside: a link could
 * otherwise act on a payment the person did not choose. The identity service sends the phone back to
 * costsnap://identity-done when a check ends: that opens Settings, where the result shows.
 */
const ROUTES = ['/', '/capture', '/history', '/settings', ...(__DEV__ ? ['/dev/gallery'] : [])]

/** Links the app is sent back to from elsewhere, and the screen each one opens. */
const RETURNS: Record<string, string> = { '/identity-done': '/settings' }

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const url = new URL(path, 'costsnap://app')
    const route = (
      url.protocol === 'costsnap:' && url.host && url.host !== 'app' ? `/${url.host}${url.pathname}` : url.pathname
    ).replace(/\/+$/, '')
    if (RETURNS[route]) return RETURNS[route]
    if (ROUTES.includes(route) || route.startsWith('/proof/')) return route || '/'
  } catch {
    // fall through
  }
  return '/'
}
