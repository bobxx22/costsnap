import { useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { ReviewScreen } from '@/src/design/screens/ReviewScreen'
import { walletError } from '@/src/flow/errors'
import { useFlow } from '@/src/flow/flow-provider'
import { fieldProblem } from '@/src/flow/fields'

export default function Review() {
  const router = useRouter()
  const flow = useFlow()
  const wallet = useSeekerWallet()
  const [confirming, setConfirming] = useState(false)
  const fields = flow.state.fields
  const openedWith = useRef(fields)

  // Only on arrival: a screen still in the stack must not redirect when the flow is reset elsewhere.
  useEffect(() => {
    if (!openedWith.current) router.dismissTo('/')
  }, [router])

  if (!fields) return null

  return (
    <ReviewScreen
      imageUri={flow.state.file?.mime.startsWith('image/') ? flow.state.file.uri : null}
      fields={fields}
      onChange={(next) => flow.setFields({ ...next, unsure: next.unsure.filter((f) => !changed(fields, next, f)) })}
      onConfirm={() => {
        if (confirming) return
        const problem = fieldProblem(fields)
        if (problem) {
          Alert.alert('Check the receipt', problem)
          return
        }
        const normalized = {
          ...fields,
          currency: fields.currency.trim().toUpperCase(),
          time: fields.time?.trim() || null,
        }
        if (normalized.currency !== fields.currency || normalized.time !== fields.time) flow.setFields(normalized)
        if (wallet.account) {
          router.push('/match')
          return
        }
        // The payment is searched in the connected wallet: connect first, then continue.
        setConfirming(true)
        wallet
          .connect()
          .then(() => router.push('/match'))
          .catch((err) => {
            const error = walletError(err)
            if (error.kind !== 'sign_rejected') Alert.alert('Wallet', error.message)
          })
          .finally(() => setConfirming(false))
      }}
      onRetake={() => router.replace('/capture')}
    />
  )
}

/** A field the user edited is no longer "unsure". */
function changed<T extends object>(before: T, after: T, key: string): boolean {
  return (before as Record<string, unknown>)[key] !== (after as Record<string, unknown>)[key]
}
