import { requestPermissionsAsync, saveToLibraryAsync } from 'expo-media-library/legacy'
import { Alert } from 'react-native'

/**
 * A photo taken in the app lives only in the app's own folder, but the proof page can check a receipt only
 * against the same file. After a proof is written, offer to copy the photo into the gallery (byte for byte), so
 * it can be sent with the proof link.
 */
export function offerToKeepPhoto(uri: string) {
  Alert.alert(
    'Keep the receipt photo?',
    'The proof page checks the receipt against this exact file. Save the photo to your gallery so you can send it with the link.',
    [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Save photo',
        onPress: () => {
          void (async () => {
            try {
              const permission = await requestPermissionsAsync(true, ['photo'])
              if (!permission.granted) {
                Alert.alert('Gallery', 'Saving needs permission to add photos. You can allow it in Android settings.')
                return
              }
              await saveToLibraryAsync(uri)
              Alert.alert('Gallery', 'The receipt photo is in your gallery.')
            } catch (err) {
              console.warn('keep photo', err)
              Alert.alert('Gallery', 'The photo could not be saved.')
            }
          })()
        },
      },
    ],
  )
}
