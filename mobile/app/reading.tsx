import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { ReadingScreen } from '@/src/design/screens/ReadingScreen'
import { useFlow } from '@/src/flow/flow-provider'
import { blankFields } from '@/src/receipt/files'

export default function Reading() {
  const router = useRouter()
  const flow = useFlow()
  const mounted = useRef(true)
  const startedWith = useRef(flow.state.file)

  async function run() {
    // A read that was cancelled or replaced resolves false; and once this screen is gone, it must not navigate.
    if ((await flow.read()) && mounted.current) router.replace('/review')
  }

  useEffect(() => {
    mounted.current = true
    if (!startedWith.current) router.dismissTo('/')
    else void run()
    return () => {
      mounted.current = false
    }
    // Runs once per visit: the file is already kept and hashed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <ReadingScreen
      imageUri={flow.state.file?.mime.startsWith('image/') ? flow.state.file.uri : ''}
      steps={flow.state.steps}
      error={flow.state.readError}
      onRetry={() => void run()}
      onEnterByHand={() => {
        // Keep the photo (its hash goes into the proof); only the fields are typed. This also cancels the read.
        flow.setFields(blankFields())
        router.replace('/review')
      }}
      onCancel={() => {
        flow.reset()
        router.dismissTo('/')
      }}
    />
  )
}
