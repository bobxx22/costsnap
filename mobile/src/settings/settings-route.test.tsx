import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { Alert, Linking } from 'react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountContextValue } from '../account/account-provider'
import { accountNew, accountSignedIn } from '../design/mocks'

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'

const { router, wallet, account } = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn(), dismissTo: vi.fn(), canGoBack: () => true },
  wallet: { current: {} as Record<string, unknown> },
  account: { current: {} as Record<string, unknown> },
}))

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))
// These packages import the Expo runtime, which cannot load under Node; the screen only needs stand-ins.
vi.mock('expo-haptics', () => ({
  impactAsync: vi.fn(async () => {}),
  notificationAsync: vi.fn(async () => {}),
  selectionAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}))
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]) }
})
vi.mock('expo-web-browser', () => ({
  openAuthSessionAsync: vi.fn(async () => ({ type: 'success', url: 'costsnap://identity-done' })),
}))
vi.mock('@/components/seeker-wallet-provider', () => ({ useSeekerWallet: () => wallet.current }))
vi.mock('@/src/account/account-provider', () => ({ useAccount: () => account.current }))
vi.mock('@/src/settings/export', () => ({
  downloadExport: vi.fn(async () => ({ uri: 'file:///cache/exports/costsnap-proofs-2026-12-14.zip' })),
  shareExport: vi.fn(async () => {}),
}))

const WebBrowser = await import('expo-web-browser')
const exporter = await import('@/src/settings/export')
const { default: SettingsRoute } = await import('@/app/settings')

function signedIn(overrides: Partial<AccountContextValue> = {}): AccountContextValue {
  return {
    session: 'signed_in',
    account: accountSignedIn,
    signIn: vi.fn(async () => null),
    refresh: vi.fn(async () => null),
    signOut: vi.fn(async () => {}),
    linkTelegram: vi.fn(async () => ({
      ok: true as const,
      url: 'https://t.me/costsnap_bot?start=AbCdEfGhIjKlMnOpQrStUvWx',
      expiresAt: '2026-12-14T00:15:00Z',
    })),
    setTelegram: vi.fn(async (req) => ({
      ok: true as const,
      telegram: { ...accountSignedIn.telegram, linked: !req.unlink, autoSend: req.autoSend ?? true },
    })),
    sendTelegram: vi.fn(async () => ({ ok: true as const, sent: true as const })),
    startIdentity: vi.fn(async () => ({
      ok: true as const,
      url: 'https://verify.didit.me/session/abc',
      identity: { status: 'pending' as const, testMode: false, updatedAt: null },
    })),
    exportProofs: vi.fn(async (deliver) => ({
      ok: true as const,
      count: 12,
      url: deliver === 'download' ? 'https://x.supabase.co/storage/v1/object/sign/e.zip?token=t' : null,
      expiresAt: null,
    })),
    loadProofs: vi.fn(async () => ({ ok: true as const, proofs: [] })),
    remoteProof: vi.fn(() => undefined),
    proofFile: vi.fn(async () => ({
      ok: false as const,
      error: { kind: 'unknown' as const, message: 'x', retryable: false },
    })),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  wallet.current = {
    account: { address: WALLET, label: 'Wallet' },
    connecting: false,
    disconnect: vi.fn(async () => {}),
  }
  account.current = signedIn() as unknown as Record<string, unknown>
  vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const current = () => account.current as unknown as AccountContextValue

describe('Settings route', () => {
  it('asks before it disconnects, then signs out, disconnects and goes home', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {})
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Disconnect wallet'))
    expect(alert).toHaveBeenCalledTimes(1)
    const [title, message, buttons] = alert.mock.calls[0]!
    expect(title).toBe('Disconnect wallet')
    expect(message).toBe(
      'Disconnect 7xKX…gAsU? Your proofs stay on Solana and with CostSnap. You can connect again any time.',
    )
    expect(wallet.current.disconnect).not.toHaveBeenCalled()
    buttons!.find((b) => b.text === 'Disconnect')!.onPress!()
    await waitFor(() => expect(router.dismissTo).toHaveBeenCalledWith('/'))
    expect(current().signOut).toHaveBeenCalled()
    expect(wallet.current.disconnect).toHaveBeenCalled()
    await screen.unmount()
  })

  it('does not disconnect while a sign-in runs', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {})
    account.current = signedIn({ session: 'signing_in', account: null }) as unknown as Record<string, unknown>
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Disconnect wallet'))
    expect(alert).not.toHaveBeenCalled()
    expect(current().signOut).not.toHaveBeenCalled()
    expect(wallet.current.disconnect).not.toHaveBeenCalled()
    await screen.unmount()
  })

  it('opens the identity check and comes back to costsnap://identity-done, then reloads the account', async () => {
    account.current = signedIn({ account: accountNew }) as unknown as Record<string, unknown>
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Verify with passport or ID'))
    await waitFor(() =>
      expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledWith(
        'https://verify.didit.me/session/abc',
        'costsnap://identity-done',
      ),
    )
    await waitFor(() => expect(current().refresh).toHaveBeenCalled())
    await screen.unmount()
  })

  it('opens the Telegram link the server gave', async () => {
    account.current = signedIn({ account: accountNew }) as unknown as Record<string, unknown>
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Link Telegram'))
    await waitFor(() =>
      expect(Linking.openURL).toHaveBeenCalledWith('https://t.me/costsnap_bot?start=AbCdEfGhIjKlMnOpQrStUvWx'),
    )
    expect(await screen.findByText('Tap Start in Telegram to link the chat, then come back here.')).toBeTruthy()
    await screen.unmount()
  })

  it('downloads the export and hands it to the share sheet; sends it to Telegram on request', async () => {
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Export all proofs (ZIP)'))
    await waitFor(() => expect(exporter.shareExport).toHaveBeenCalled())
    expect(current().exportProofs).toHaveBeenCalledWith('download')
    expect(exporter.downloadExport).toHaveBeenCalledWith('https://x.supabase.co/storage/v1/object/sign/e.zip?token=t')
    expect(await screen.findByText('Exported 12 proofs.')).toBeTruthy()
    await fireEvent.press(screen.getByText('Send the export to Telegram'))
    expect(await screen.findByText('The ZIP with 12 proofs is on its way to Telegram.')).toBeTruthy()
    expect(current().exportProofs).toHaveBeenLastCalledWith('telegram')
    await screen.unmount()
  })

  it("shows the server's error, and opens the site's privacy page", async () => {
    const error = { kind: 'limit' as const, message: 'At most 10 exports a day. Try again tomorrow.', retryable: false }
    account.current = signedIn({
      exportProofs: vi.fn(async () => ({ ok: false as const, error })),
    }) as unknown as Record<string, unknown>
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Export all proofs (ZIP)'))
    expect(await screen.findByText(error.message)).toBeTruthy()
    expect(exporter.downloadExport).not.toHaveBeenCalled()
    await fireEvent.press(screen.getByText('Privacy'))
    expect(Linking.openURL).toHaveBeenCalledWith('https://costsnap.test/privacy')
    await screen.unmount()
  })

  it('signs in from the button and says nothing when the wallet declines', async () => {
    const declined = {
      kind: 'sign_rejected' as const,
      message: 'Signing was cancelled in the wallet.',
      retryable: true,
    }
    account.current = signedIn({
      session: 'signed_out',
      account: null,
      signIn: vi.fn(async () => declined),
    }) as unknown as Record<string, unknown>
    const screen = await render(<SettingsRoute />)
    await fireEvent.press(screen.getByText('Sign in with wallet'))
    await waitFor(() => expect(current().signIn).toHaveBeenCalled())
    expect(screen.queryByText(declined.message)).toBeNull()
    await screen.unmount()
  })
})
