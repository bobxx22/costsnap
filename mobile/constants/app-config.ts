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
  /**
   * Test builds only (EXPO_PUBLIC_COSTSNAP_DEMO=1): a receipt of one's own is matched against the sample's public
   * payer, so the whole path can be tried without paying. Its proofs say they are samples. Never in a release.
   */
  static demoPayer = process.env.EXPO_PUBLIC_COSTSNAP_DEMO === '1'
}
