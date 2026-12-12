import { Redirect } from 'expo-router'
import { Gallery } from '@/src/design/preview/Gallery'

/** Every screen in every state on mock data, for development builds only (costsnap://dev/gallery there). */
export default function GalleryRoute() {
  if (!__DEV__) return <Redirect href="/" />
  return <Gallery />
}
