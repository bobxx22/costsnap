import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { ReadingScreen } from '@/src/design/screens/ReadingScreen'
import { useFlow } from '@/src/flow/flow-provider'
import { blankFields } from '@/src/receipt/files'

export default function Reading() {
  const router = useRouter()
  const flow = useFlow()
  const started = useRef(false)

  async function run() {
    if (await flow.read()) router.replace('/review')
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!flow.state.file) {
      router.replace('/')
      return
    }
    void run()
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
        // Keep the photo (its hash goes into the proof); only the fields are typed.
        flow.setFields(blankFields())
        router.replace('/review')
      }}
      onCancel={() => {
        flow.reset()
        router.replace('/')
      }}
    />
  )
}
