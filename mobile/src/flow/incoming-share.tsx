import { useIncomingShare } from 'expo-sharing'
import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import { useFlow } from './flow-provider'

/**
 * A photo or PDF shared to CostSnap from another app (gallery, files, mail) starts a receipt, as if it had been
 * picked on the capture screen.
 */
export function IncomingShare() {
  const { resolvedSharedPayloads, clearSharedPayloads } = useIncomingShare()
  const flow = useFlow()
  const router = useRouter()
  const handled = useRef<string | null>(null)

  useEffect(() => {
    const shared = resolvedSharedPayloads
      .map((p) => ({
        uri: (p as { contentUri?: string | null }).contentUri ?? null,
        mime: (p as { contentMimeType?: string | null }).contentMimeType ?? null,
      }))
      .find((p) => p.uri && p.mime && (p.mime.startsWith('image/') || p.mime === 'application/pdf'))
    if (!shared?.uri || !shared.mime || handled.current === shared.uri) return
    handled.current = shared.uri
    flow
      .beginWithFile(shared.uri, shared.mime, 'file')
      .then(() => router.push('/reading'))
      .catch(() => Alert.alert('Receipt', 'The shared file could not be opened. Try a photo or a PDF.'))
      .finally(() => clearSharedPayloads())
  }, [resolvedSharedPayloads, clearSharedPayloads, flow, router])

  return null
}
