import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { ResultScreen } from '@/src/design/screens/ResultScreen'
import { useFlow } from '@/src/flow/flow-provider'

export default function Result() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const option = flow.selected

  useEffect(() => {
    if (!option) router.replace('/')
  }, [option, router])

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
          if (proof) router.replace({ pathname: '/proof/[id]', params: { id: proof.id, fresh: '1' } })
        })
      }}
      onBack={() => router.back()}
    />
  )
}
