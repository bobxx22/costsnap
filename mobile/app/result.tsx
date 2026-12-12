import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { ResultScreen } from '@/src/design/screens/ResultScreen'
import { useFlow } from '@/src/flow/flow-provider'

export default function Result() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const option = flow.selected
  const openedWith = useRef(Boolean(option))
  const mounted = useRef(true)

  // Only on arrival: a screen still in the stack must not redirect when the flow is reset elsewhere.
  useEffect(() => {
    if (!openedWith.current) router.dismissTo('/')
  }, [router])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  if (!option) return null

  return (
    <ResultScreen
      valuation={option.valuation}
      signing={flow.state.signing}
      error={flow.state.signError}
      onSign={() => {
        const account = wallet.account
        if (!account || flow.state.signing === 'awaiting_wallet' || flow.state.signing === 'sending') return
        void flow.sign({ address: account.address, signMessage: wallet.signMessage }).then((proof) => {
          // Left while Solana was confirming: the proof is in the history; the screen in front stays.
          if (proof && mounted.current)
            router.replace({ pathname: '/proof/[id]', params: { id: proof.id, fresh: '1' } })
        })
      }}
      onBack={() => router.back()}
    />
  )
}
