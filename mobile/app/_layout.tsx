import { Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold } from '@expo-google-fonts/geist'
import {
  GeistMono_400Regular,
  GeistMono_500Medium,
  GeistMono_600SemiBold,
  GeistMono_700Bold,
} from '@expo-google-fonts/geist-mono'
import { useFonts } from 'expo-font'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import 'react-native-reanimated'
import { AppProviders } from '@/components/app-providers'
import { theme } from '@/src/design/theme'
import { IncomingShare } from '@/src/flow/incoming-share'

void SplashScreen.preventAutoHideAsync().catch(() => {})

export default function RootLayout() {
  const [loaded, failed] = useFonts({
    Geist_400Regular,
    Geist_500Medium,
    Geist_600SemiBold,
    Geist_700Bold,
    GeistMono_400Regular,
    GeistMono_500Medium,
    GeistMono_600SemiBold,
    GeistMono_700Bold,
  })

  useEffect(() => {
    if (loaded || failed) void SplashScreen.hideAsync().catch(() => {})
  }, [loaded, failed])

  if (!loaded && !failed) return null

  return (
    <AppProviders>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.bg },
          animation: 'fade',
        }}
      />
      <IncomingShare />
      <StatusBar style="light" />
    </AppProviders>
  )
}
