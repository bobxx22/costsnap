import { fireEvent, render } from '@testing-library/react-native'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatchOption } from '../api/types'
import { candidates, receiptKyivDinner, valuation } from '../design/mocks'

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'

const { router, flow, wallet } = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn(), dismissTo: vi.fn() },
  flow: { current: {} as Record<string, unknown> },
  wallet: { current: {} as Record<string, unknown> },
}))

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))
// These packages import the Expo runtime, which cannot load under Node; the screens only need stand-ins.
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
vi.mock('expo-image', async () => {
  const { View } = await import('react-native')
  return { Image: View }
})
// A focus effect runs on mount and is cleaned up on unmount, as when the screen is left.
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useRouter: () => router,
    useFocusEffect: (effect: () => void | (() => void)) => useEffect(() => effect(), [effect]),
  }
})
vi.mock('@/components/seeker-wallet-provider', () => ({ useSeekerWallet: () => wallet.current }))
vi.mock('@/src/flow/flow-provider', () => ({ useFlow: () => flow.current }))

const { default: Match } = await import('@/app/match')
const { default: Result } = await import('@/app/result')

const option: MatchOption = {
  candidate: candidates[0]!,
  valuation: { ...valuation, payment: candidates[0]!.payment },
  attestation: { message: 'CostSnap proof v1', token: 'seal' },
}

function flowWith(source: 'camera' | 'sample') {
  return {
    state: {
      source,
      fields: receiptKyivDinner,
      match: { state: 'ready', options: [option], error: null },
      selected: option.candidate.payment.signature,
      pastedSignature: null,
      signing: 'idle',
      signError: null,
    },
    selected: option,
    match: vi.fn(async () => {}),
    lookUpPayment: vi.fn(async () => {}),
    select: vi.fn(),
    confirmSelection: vi.fn(),
    prepareUpload: vi.fn(),
    leaveResult: vi.fn(),
    sign: vi.fn(async () => null),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  wallet.current = { account: { address: WALLET, label: 'Wallet' }, signMessage: vi.fn() }
  flow.current = flowWith('camera')
})

describe('Match and Result routes', () => {
  it('confirms the chosen payment before its result opens', async () => {
    const screen = await render(<Match />)
    await fireEvent.press(screen.getByText('Lock rate for payment'))
    const confirm = flow.current.confirmSelection as ReturnType<typeof vi.fn>
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(router.push).toHaveBeenCalledWith('/result')
    expect(confirm.mock.invocationCallOrder[0]!).toBeLessThan(router.push.mock.invocationCallOrder[0]!)
    await screen.unmount()
  })

  it('starts the upload on arrival, and stops a signing that has not reached the wallet when left', async () => {
    const screen = await render(<Result />)
    expect(flow.current.prepareUpload).toHaveBeenCalledTimes(1)
    expect(flow.current.leaveResult).not.toHaveBeenCalled()
    expect(screen.getByText(/CostSnap keeps the receipt file privately as evidence/)).toBeTruthy()
    await screen.unmount()
    expect(flow.current.leaveResult).toHaveBeenCalledTimes(1)
  })

  it('says the sample file is public and that nothing is uploaded for it', async () => {
    flow.current = flowWith('sample')
    const screen = await render(<Result />)
    expect(
      screen.getByText(/The sample receipt is a public file that comes with the app; nothing is uploaded/),
    ).toBeTruthy()
    expect(screen.queryByText(/it is never public/)).toBeNull()
    await screen.unmount()
  })
})
