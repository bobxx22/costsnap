import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSignedIn, proof as mockProof } from '../design/mocks'

const WALLET = accountSignedIn.wallet
const proof = { ...mockProof, signature: '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn', signer: WALLET }

const { router, account, flow } = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn(), dismissTo: vi.fn() },
  account: { current: {} as Record<string, unknown> },
  flow: { current: {} as Record<string, unknown> },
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
vi.mock('expo-linear-gradient', async () => {
  const { View } = await import('react-native')
  return { LinearGradient: View }
})
vi.mock('@react-native-clipboard/clipboard', () => ({ default: { setString: vi.fn() } }))
vi.mock('expo-router', () => ({ useRouter: () => router, useLocalSearchParams: () => ({ id: proof.id }) }))
vi.mock('@/src/account/account-provider', () => ({ useAccount: () => account.current }))
vi.mock('@/src/flow/flow-provider', () => ({ useFlow: () => flow.current }))
vi.mock('@/src/storage/proofs', () => ({ findProof: vi.fn(async () => proof) }))
vi.mock('@/src/settings/email', () => ({ loadEmail: vi.fn(async () => 'name@example.com') }))
vi.mock('@/src/delivery/send-email', () => ({
  receiptAttachment: vi.fn(async () => 'file:///docs/receipts/kept.jpg'),
  emailProof: vi.fn(async () => 'mail'),
}))

const sender = await import('@/src/delivery/send-email')
const { default: ProofRoute } = await import('@/app/proof/[id]')

beforeEach(() => {
  flow.current = { state: { source: null, file: null }, lastProof: () => null, reset: vi.fn() }
  account.current = {
    session: 'signed_in',
    account: accountSignedIn,
    remoteProof: () => undefined,
    proofFile: vi.fn(async () => ({ ok: true, url: 'https://x/f', contentType: 'image/jpeg', expiresAt: 'x' })),
    sendTelegram: vi.fn(async () => ({ ok: true, sent: true })),
  }
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('Proof route', () => {
  it('emails the proof with the receipt file to the saved address', async () => {
    const screen = await render(<ProofRoute />)
    await fireEvent.press(await screen.findByText('Email'))
    await waitFor(() =>
      expect(sender.emailProof).toHaveBeenCalledWith(proof, 'name@example.com', 'file:///docs/receipts/kept.jpg'),
    )
    // The file CostSnap holds may be fetched for the signed-in wallet's own proof.
    const [, link] = vi.mocked(sender.receiptAttachment).mock.lastCall!
    expect(link).toBeTypeOf('function')
    await link!()
    expect(account.current.proofFile).toHaveBeenCalledWith(proof.signature)
    await screen.unmount()
  })

  it('sends the proof to the linked Telegram chat and says so', async () => {
    const screen = await render(<ProofRoute />)
    await fireEvent.press(await screen.findByText('Send to Telegram'))
    expect(await screen.findByText('Sent to Telegram')).toBeTruthy()
    expect(account.current.sendTelegram).toHaveBeenCalledWith(proof.signature)
    await screen.unmount()
  })

  it('shows the error when Telegram could not be reached', async () => {
    const error = { kind: 'network', message: 'Telegram could not be reached. Try again in a minute.', retryable: true }
    account.current.sendTelegram = vi.fn(async () => ({ ok: false, error }))
    const screen = await render(<ProofRoute />)
    await fireEvent.press(await screen.findByText('Send to Telegram'))
    expect(await screen.findByText(error.message)).toBeTruthy()
    await screen.unmount()
  })

  it('offers Telegram only for a linked chat, and the held file only for the own proofs of a signed-in wallet', async () => {
    account.current = {
      ...account.current,
      account: { ...accountSignedIn, telegram: { linked: false, username: null, autoSend: true } },
    }
    let screen = await render(<ProofRoute />)
    expect(await screen.findByText('Email')).toBeTruthy()
    expect(screen.queryByText('Send to Telegram')).toBeNull()
    await screen.unmount()

    account.current = { ...account.current, session: 'signed_out', account: null }
    screen = await render(<ProofRoute />)
    await fireEvent.press(await screen.findByText('Email'))
    await waitFor(() => expect(sender.receiptAttachment).toHaveBeenCalledWith(proof, null))
    expect(screen.queryByText('Send to Telegram')).toBeNull()
    await screen.unmount()
  })
})
