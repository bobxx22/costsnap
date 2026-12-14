import Clipboard from '@react-native-clipboard/clipboard'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Linking, Share } from 'react-native'
import { useAccount } from '@/src/account/account-provider'
import { emailProof, receiptAttachment } from '@/src/delivery/send-email'
import type { ProofScreenProps, UiError } from '@/src/design/contract'
import { ProofScreen } from '@/src/design/screens/ProofScreen'
import { useFlow } from '@/src/flow/flow-provider'
import { offerToKeepPhoto } from '@/src/receipt/keep-photo'
import { loadEmail } from '@/src/settings/email'
import { findProof, type KeptProof } from '@/src/storage/proofs'

const EMAIL_FAILED: UiError = {
  kind: 'unknown',
  message: 'The email could not be opened. Use Share to send the link instead.',
  retryable: true,
}

export default function ProofRoute() {
  const router = useRouter()
  const flow = useFlow()
  const account = useAccount()
  const { lastProof } = flow
  const { remoteProof } = account
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>()
  const [proof, setProof] = useState<KeptProof | null>(null)
  const [delivery, setDelivery] = useState<ProofScreenProps['delivery']>('idle')
  const [deliveryError, setDeliveryError] = useState<UiError | null>(null)
  // A photo taken in the app for the proof just written: offer to keep it once, if it is the file the proof names.
  const photo = useRef(fresh === '1' && flow.state.source === 'camera' ? flow.state.file : null)
  // One delivery at a time; read in handlers only.
  const delivering = useRef(false)

  useEffect(() => {
    let live = true
    void findProof(String(id)).then((stored) => {
      if (!live) return
      // A proof just written that the phone's list could not keep is still shown once, with its link; a proof from
      // the signed-in wallet's list on the server is shown from that list.
      const last = lastProof()
      const found = stored ?? (last && last.id === String(id) ? last : undefined) ?? remoteProof(String(id))
      if (found) {
        setProof(found)
        if (photo.current && photo.current.hash === found.receiptHash) offerToKeepPhoto(photo.current.uri)
        photo.current = null
      } else router.dismissTo('/')
    })
    return () => {
      live = false
    }
  }, [id, router, lastProof, remoteProof])

  if (!proof) return null

  const explorer = `https://explorer.solana.com/tx/${proof.signature}${proof.network === 'devnet' ? '?cluster=devnet' : ''}`
  const signedIn = account.session === 'signed_in' && account.account !== null
  // The server sends only the signed-in wallet's own proofs; one signed by another wallet is not offered.
  const ownProof = signedIn && (proof.signer === undefined || proof.signer === account.account?.wallet)
  const telegramLinked = ownProof && account.account?.telegram.linked === true

  /** Runs one delivery: its state while it runs, and its error. */
  const deliver = (state: 'emailing' | 'sending_telegram', action: () => Promise<UiError | null>) => {
    if (delivering.current) return
    delivering.current = true
    setDelivery(state)
    setDeliveryError(null)
    void action()
      .then((failure) => {
        setDeliveryError(failure)
        setDelivery(!failure && state === 'sending_telegram' ? 'sent_telegram' : 'idle')
      })
      .catch((err) => {
        console.warn(state, err)
        setDeliveryError(EMAIL_FAILED)
        setDelivery('idle')
      })
      .finally(() => {
        delivering.current = false
      })
  }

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
      onEmail={() =>
        deliver('emailing', async () => {
          // The receipt file goes with the link: the one kept on this phone, else the one CostSnap holds.
          const proofFile = account.proofFile
          const [to, attachment] = await Promise.all([
            loadEmail(),
            receiptAttachment(proof, ownProof ? () => proofFile(proof.signature) : null),
          ])
          await emailProof(proof, to, attachment)
          return null
        })
      }
      onSendTelegram={
        telegramLinked
          ? () =>
              deliver('sending_telegram', async () => {
                const res = await account.sendTelegram(proof.signature)
                return res.ok ? null : res.error
              })
          : null
      }
      delivery={delivery}
      deliveryError={deliveryError}
    />
  )
}
