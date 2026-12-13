import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import type { Proof } from '@/src/design/contract'
import { HomeScreen } from '@/src/design/screens/HomeScreen'
import { walletError } from '@/src/flow/errors'
import { useFlow } from '@/src/flow/flow-provider'
import { loadProofs } from '@/src/storage/proofs'
import { walletStateOf } from '@/src/flow/wallet-state'

export default function Home() {
  const router = useRouter()
  const wallet = useSeekerWallet()
  const flow = useFlow()
  const [proofs, setProofs] = useState<Proof[]>([])
  // A double tap must not start the sample twice.
  const starting = useRef(false)

  useFocusEffect(
    useCallback(() => {
      let live = true
      void loadProofs().then((list) => live && setProofs(list))
      return () => {
        live = false
      }
    }, []),
  )

  return (
    <HomeScreen
      wallet={walletStateOf(wallet)}
      recentProofs={proofs}
      onConnect={() => {
        if (wallet.account || wallet.connecting) return
        wallet.connect().catch((err) => {
          const error = walletError(err)
          if (error.kind !== 'sign_rejected') Alert.alert('Wallet', error.message)
        })
      }}
      onOpenSettings={() => router.push('/settings')}
      onOpenHistory={() => router.push('/history')}
      onScan={() => router.push('/capture')}
      onTrySample={() => {
        if (starting.current) return
        starting.current = true
        flow
          .beginSample()
          .then(() => router.push('/review'))
          .catch((err) => {
            console.warn('sample', err)
            Alert.alert('Sample', 'The sample receipt could not be opened.')
          })
          .finally(() => {
            starting.current = false
          })
      }}
      onOpenProof={(id) => router.push({ pathname: '/proof/[id]', params: { id } })}
    />
  )
}
