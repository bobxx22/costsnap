import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { MatchScreen } from '@/src/design/screens/MatchScreen'
import { ERRORS } from '@/src/flow/errors'
import { useFlow } from '@/src/flow/flow-provider'

export default function Match() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const address = wallet.account?.address
  const { fields, match, selected, pastedSignature } = flow.state
  // Stable callbacks; a search runs only when the wallet, the confirmed fields or the pasted transaction changed, or
  // the options went stale.
  const runMatch = flow.match
  const lookUpPayment = flow.lookUpPayment
  const openedWith = useRef(Boolean(fields && address))

  // Only on arrival: a screen still in the stack must not redirect when the flow is reset elsewhere.
  useEffect(() => {
    if (!openedWith.current) router.dismissTo('/')
  }, [router])

  // Each time the screen is shown (also when coming back from the result).
  useFocusEffect(
    useCallback(() => {
      if (address) void runMatch(address)
    }, [address, runMatch]),
  )

  if (!fields) return null

  const state = match.state === 'idle' ? 'loading' : match.state
  return (
    <MatchScreen
      receipt={fields}
      state={state}
      candidates={match.options.map((o) => o.candidate)}
      selectedSignature={selected}
      error={state === 'empty' ? ERRORS.noPayments : match.error}
      pastedSignature={pastedSignature}
      onSelect={(signature) => flow.select(signature)}
      onConfirm={() => {
        if (!flow.selected) return
        // The person chose this payment: its result may start saving the receipt file to CostSnap.
        flow.confirmSelection()
        router.push('/result')
      }}
      onRetry={() => {
        if (address) void runMatch(address, true)
      }}
      onBack={() => router.back()}
      onUseSignature={(signature) => {
        if (flow.state.source === 'sample') {
          Alert.alert(
            'Not for the sample',
            'The sample receipt always uses its own public payment. Paste a transaction signature with a receipt of your own.',
          )
          return
        }
        if (address) void lookUpPayment(address, signature)
      }}
      onClearSignature={() => {
        if (address) void lookUpPayment(address, null)
      }}
    />
  )
}
