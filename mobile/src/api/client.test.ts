import { describe, expect, it, vi } from 'vitest'
import { candidates, valuation } from '../design/mocks'
import type { MatchOption, MatchResponse } from './types'

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))
const { checkedMatch, NETWORK_ERROR } = await import('./client')

// Made-up options from the design's mock data.
const option: MatchOption = {
  candidate: { ...candidates[0]!, payment: { ...candidates[0]!.payment, explorerUrl: 'solana:pay?amount=1' } },
  valuation: { ...valuation, payment: { ...candidates[0]!.payment, explorerUrl: 'https://lookalike.example/tx' } },
  attestation: { message: 'CostSnap proof v1', token: 'seal' },
}

describe('checkedMatch', () => {
  it('makes explorer links on the phone from the payment signature', () => {
    const res = checkedMatch({ ok: true, options: [option], suggested: null })
    if (!res.ok) throw new Error('expected ok')
    const signature = option.candidate.payment.signature
    expect(res.options[0]!.candidate.payment.explorerUrl).toBe(`https://explorer.solana.com/tx/${signature}`)
    expect(res.options[0]!.valuation.payment.explorerUrl).toBe(`https://explorer.solana.com/tx/${signature}`)
  })

  it('turns an answer the screens cannot use into an error instead of a screen left loading', () => {
    const broken = [
      { ok: true, options: [{}], suggested: null },
      { ok: true, options: [{ ...option, attestation: undefined }], suggested: null },
      { ok: true, options: 'none', suggested: null },
      { ok: true, options: [option], suggested: 7 },
    ] as unknown as MatchResponse[]
    for (const res of broken) expect(checkedMatch(res)).toEqual({ ok: false, error: NETWORK_ERROR })
  })

  it('passes errors through as they are', () => {
    const error = { kind: 'limit' as const, message: 'x', retryable: false }
    expect(checkedMatch({ ok: false, error })).toEqual({ ok: false, error })
  })
})
