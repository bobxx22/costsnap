import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useState } from 'react'
import { useAccount } from '@/src/account/account-provider'
import type { Proof } from '@/src/design/contract'
import { HistoryScreen } from '@/src/design/screens/HistoryScreen'
import { loadProofs, mergeProofs } from '@/src/storage/proofs'

export default function History() {
  const router = useRouter()
  const { session, loadProofs: loadServerProofs } = useAccount()
  const signedIn = session === 'signed_in'
  const [local, setLocal] = useState<Proof[]>([])
  const [server, setServer] = useState<Proof[]>([])

  useFocusEffect(
    useCallback(() => {
      let live = true
      void loadProofs().then((list) => live && setLocal(list))
      // Signed in, the list also has the wallet's proofs written on other phones (or before a reinstall).
      if (signedIn) {
        void loadServerProofs().then((res) => {
          if (live && res.ok) setServer(res.proofs)
        })
      }
      return () => {
        live = false
      }
    }, [signedIn, loadServerProofs]),
  )

  return (
    <HistoryScreen
      proofs={mergeProofs(local, signedIn ? server : [])}
      onOpenProof={(id) => router.push({ pathname: '/proof/[id]', params: { id } })}
      onScan={() => router.push('/capture')}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    />
  )
}
