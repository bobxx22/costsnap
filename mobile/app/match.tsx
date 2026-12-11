import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { MatchScreen } from '@/src/design/screens/MatchScreen'
import { ERRORS } from '@/src/flow/errors'
import { useFlow } from '@/src/flow/flow-provider'

export default function Match() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const address = wallet.account?.address
  const { fields, match, selected } = flow.state
  // Stable callback: the search runs again only when the wallet or the confirmed fields change.
  const runMatch = flow.match

  useEffect(() => {
    if (!fields || !address) {
      router.replace('/')
      return
    }
    void runMatch(address)
  }, [address, fields, runMatch, router])

  if (!fields) return null

  const state = match.state === 'idle' ? 'loading' : match.state
  return (
    <MatchScreen
      receipt={fields}
      state={state}
      candidates={match.options.map((o) => o.candidate)}
      selectedSignature={selected}
      error={state === 'empty' ? ERRORS.noPayments : match.error}
      onSelect={(signature) => flow.select(signature)}
      onConfirm={() => {
        if (flow.selected) router.push('/result')
      }}
      onRetry={() => address && void flow.match(address, true)}
      onBack={() => router.back()}
    />
  )
}
