import { CameraView, useCameraPermissions } from 'expo-camera'
import * as DocumentPicker from 'expo-document-picker'
import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { CaptureScreen } from '@/src/design/screens/CaptureScreen'
import { theme } from '@/src/design/theme'
import { useFlow } from '@/src/flow/flow-provider'

export default function Capture() {
  const router = useRouter()
  const flow = useFlow()
  const camera = useRef<CameraView>(null)
  const [permission, requestPermission] = useCameraPermissions()
  const [flash, setFlash] = useState<'off' | 'on'>('off')
  const [busy, setBusy] = useState(false)

  async function start(uri: string, mime: string, source: 'camera' | 'file') {
    try {
      await flow.beginWithFile(uri, mime, source)
      router.replace('/reading')
    } catch (err) {
      console.warn('receipt file', err)
      Alert.alert('Receipt', 'This file could not be opened. Try a photo or a PDF.')
    } finally {
      setBusy(false)
    }
  }

  const slot = permission?.granted ? (
    <CameraView
      ref={camera}
      style={StyleSheet.absoluteFill}
      facing="back"
      enableTorch={flash === 'on'}
      animateShutter={false}
    />
  ) : (
    <View style={styles.permission}>
      <Text style={styles.permissionText}>
        {permission?.canAskAgain === false
          ? 'Camera access is off for CostSnap. Turn it on in Android settings, or pick a photo or PDF instead.'
          : 'CostSnap needs the camera to photograph the receipt. A smaller copy is sent to read the fields. Once you pick the payment to prove, the photo itself goes to CostSnap and is kept privately as evidence.'}
      </Text>
      {permission?.canAskAgain !== false ? (
        <Pressable
          onPress={() => void requestPermission()}
          accessibilityRole="button"
          accessibilityLabel="Allow camera"
          style={styles.permissionButton}
        >
          <Text style={styles.permissionButtonText}>Allow camera</Text>
        </Pressable>
      ) : null}
    </View>
  )

  return (
    <CaptureScreen
      cameraSlot={slot}
      flash={flash}
      onToggleFlash={() => setFlash((f) => (f === 'on' ? 'off' : 'on'))}
      onShoot={() => {
        if (busy) return
        if (!permission?.granted) {
          void requestPermission()
          return
        }
        setBusy(true)
        camera.current
          ?.takePictureAsync({ quality: 0.9, skipProcessing: false })
          .then((photo) => start(photo.uri, 'image/jpeg', 'camera'))
          .catch(() => {
            setBusy(false)
            Alert.alert('Camera', 'The photo could not be taken. Try again.')
          })
      }}
      onPickFile={() => {
        if (busy) return
        void DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'], copyToCacheDirectory: true }).then(
          (res) => {
            const asset = res.canceled ? undefined : res.assets[0]
            if (!asset) return
            setBusy(true)
            const mime =
              asset.mimeType ?? (asset.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg')
            void start(asset.uri, mime, 'file')
          },
        )
      }}
      onClose={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    />
  )
}

const styles = StyleSheet.create({
  permission: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.colors.cameraBackdrop,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.space.xl,
    gap: theme.space.md,
  },
  permissionText: {
    color: theme.colors.textSecondary,
    fontFamily: theme.fonts.sansRegular,
    ...theme.type.body,
    textAlign: 'center',
  },
  permissionButton: {
    minHeight: theme.sizes.touchMin,
    paddingHorizontal: theme.space.xl,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.accentGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  permissionButtonText: {
    color: theme.colors.textOnAccent,
    fontFamily: theme.fonts.sansSemiBold,
    ...theme.type.subtitle,
  },
})
