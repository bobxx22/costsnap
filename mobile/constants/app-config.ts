import { DappIdentity } from '@solana-mobile/seeker-connect-react-native'

/** The CostSnap server. Set EXPO_PUBLIC_API_URL when building; it is the only place the app talks to. */
const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? 'https://costsnap.example.com').replace(/\/+$/, '')

export class AppConfig {
  /** Payments and proofs live on mainnet; the wallet is asked for mainnet. */
  static chain = 'solana:mainnet'
  // The wallet shows and checks this URI: the server's own https domain.
  static identity: DappIdentity = {
    name: 'CostSnap',
    uri: apiUrl.startsWith('https://') ? apiUrl : 'https://costsnap.example.com',
    icon: 'icon.png',
  }
  static apiUrl = apiUrl
}
