/**
 * Android opens the app with a share intent ("Share to CostSnap") or a deep link. Share intents carry no route,
 * so anything that is not one of the app's own paths starts at Home; the shared file is picked up there.
 */
const ROUTES = [
  '/',
  '/capture',
  '/reading',
  '/review',
  '/match',
  '/result',
  '/history',
  ...(__DEV__ ? ['/dev/gallery'] : []),
]

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const url = new URL(path, 'costsnap://app')
    const route =
      url.protocol === 'costsnap:' && url.host && url.host !== 'app' ? `/${url.host}${url.pathname}` : url.pathname
    if (ROUTES.includes(route) || route.startsWith('/proof/')) return route.replace(/\/+$/, '') || '/'
  } catch {
    // fall through
  }
  return '/'
}
