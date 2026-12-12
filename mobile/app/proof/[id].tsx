import Clipboard from '@react-native-clipboard/clipboard'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Linking, Share } from 'react-native'
import type { Proof } from '@/src/design/contract'
import { ProofScreen } from '@/src/design/screens/ProofScreen'
import { useFlow } from '@/src/flow/flow-provider'
import { offerToKeepPhoto } from '@/src/receipt/keep-photo'
import { findProof } from '@/src/storage/proofs'

export default function ProofRoute() {
  const router = useRouter()
  const flow = useFlow()
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>()
  const [proof, setProof] = useState<Proof | null>(null)
  // A photo taken in the app for the proof just written: offer to keep it once.
  const photo = useRef(fresh === '1' && flow.state.source === 'camera' ? (flow.state.file?.uri ?? null) : null)

  useEffect(() => {
    let live = true
    void findProof(String(id)).then((found) => {
      if (!live) return
      if (found) {
        setProof(found)
        if (photo.current) {
          offerToKeepPhoto(photo.current)
          photo.current = null
        }
      } else router.dismissTo('/')
    })
    return () => {
      live = false
    }
  }, [id, router])

  if (!proof) return null

  const explorer = `https://explorer.solana.com/tx/${proof.signature}${proof.network === 'devnet' ? '?cluster=devnet' : ''}`

  return (
    <ProofScreen
      proof={proof}
      onShare={() => {
        void Share.share({ message: `CostSnap proof of a receipt and its Solana payment: ${proof.verifyUrl}` }).catch(
          () => {},
        )
      }}
      onCopyLink={() => Clipboard.setString(proof.verifyUrl)}
      onOpenExplorer={() => void Linking.openURL(explorer).catch(() => {})}
      onDone={() => {
        flow.reset()
        router.dismissTo('/')
      }}
    />
  )
}
