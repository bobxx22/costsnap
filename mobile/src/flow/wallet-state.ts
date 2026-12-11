import type { SeekerWalletContextValue } from '@/components/seeker-wallet-provider'
import type { WalletState } from '../design/contract'

/** The wallet as the screens see it. */
export function walletStateOf(wallet: Pick<SeekerWalletContextValue, 'account' | 'connecting'>): WalletState {
  if (wallet.account) {
    const a = wallet.account.address
    return { status: 'connected', address: a, label: `${a.slice(0, 4)}…${a.slice(-4)}` }
  }
  return { status: wallet.connecting ? 'connecting' : 'disconnected', address: null, label: null }
}
