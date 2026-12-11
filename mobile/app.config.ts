import type { ConfigContext, ExpoConfig } from 'expo/config'

/**
 * app.json plus one build-time switch: COSTSNAP_ALLOW_CLEARTEXT=1 lets a test build reach a server on plain
 * http (a local server through `adb reverse`). Release builds talk only https.
 */
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  plugins: [
    ...(config.plugins ?? []),
    ['expo-build-properties', { android: { usesCleartextTraffic: process.env.COSTSNAP_ALLOW_CLEARTEXT === '1' } }],
  ],
})
