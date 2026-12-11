import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useState } from 'react'
import type { Proof } from '@/src/design/contract'
import { HistoryScreen } from '@/src/design/screens/HistoryScreen'
import { loadProofs } from '@/src/storage/proofs'

export default function History() {
  const router = useRouter()
  const [proofs, setProofs] = useState<Proof[]>([])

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
    <HistoryScreen
      proofs={proofs}
      onOpenProof={(id) => router.push({ pathname: '/proof/[id]', params: { id } })}
      onScan={() => router.push('/capture')}
    />
  )
}
