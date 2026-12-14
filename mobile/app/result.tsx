import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useRef } from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { ResultScreen } from '@/src/design/screens/ResultScreen'
import { useFlow } from '@/src/flow/flow-provider'

export default function Result() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const option = flow.selected
  const { prepareUpload, leaveResult } = flow
  const openedWith = useRef(Boolean(option))
  const inFront = useRef(true)

  // Only on arrival: a screen still in the stack must not redirect when the flow is reset elsewhere.
  useEffect(() => {
    if (!openedWith.current) router.dismissTo('/')
  }, [router])

  // The receipt file starts on its way to CostSnap while the person reads the result, when they confirmed this
  // payment on the match screen; signing waits for it.
  useEffect(() => {
    if (option) prepareUpload()
  }, [option, prepareUpload])

  // Left, or covered by another screen (a receipt shared in meanwhile): the proof does not take over, and a signing
  // still saving the receipt stops before the wallet is asked.
  useFocusEffect(
    useCallback(() => {
      inFront.current = true
      return () => {
        inFront.current = false
        leaveResult()
      }
    }, [leaveResult]),
  )

  if (!option) return null

  return (
    <ResultScreen
      valuation={option.valuation}
      signing={flow.state.signing}
      error={flow.state.signError}
      sampleFile={flow.state.source === 'sample'}
      onSign={() => {
        const account = wallet.account
        const { signing } = flow.state
        if (!account || signing === 'uploading' || signing === 'awaiting_wallet' || signing === 'sending') return
        void flow.sign({ address: account.address, signMessage: wallet.signMessage }).then((proof) => {
          // Left while Solana was confirming: the proof is in the history; the screen in front stays.
          if (proof && inFront.current)
            router.replace({ pathname: '/proof/[id]', params: { id: proof.id, fresh: '1' } })
        })
      }}
      onBack={() => router.back()}
    />
  )
}
