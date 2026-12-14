import { describe, expect, it } from 'vitest'
import { paymentExplorerUrl, proofTextIsSample, proofTextProblem } from './proof-text'

// A made-up proof text in the server's format; wallets, hashes and signatures are invented.
const WALLET = 'srmhZP9g65qhB3SjpEgrLuv28AHTeVfaR552kQb7Jww'
const PAYMENT = '5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU'
const HASH = '7c134f1df8dde014c26d92dfc810d074e27316690e1a57038e57aa08b882b1a8'

function text(over: Partial<Record<string, string | null>> = {}): string {
  const lines: Record<string, string | null> = {
    signer: WALLET,
    'receipt sha256': HASH,
    'receipt total': '2215.00 UAH on 2026-12-10 21:53 Europe/Kyiv',
    payment: PAYMENT,
    paid: '49.02 USDC at 2026-12-10T19:55:45Z',
    rate: '1 USDC = 45.2 UAH = 0.999685 USD, hourly price at 2026-12-10T20:00:00Z, CoinGecko hourly price',
    fx: '1 USD = 45.2142 UAH, CoinGecko at 2026-12-10T20:00:00Z',
    value: '2215.70 UAH',
    sample: null,
    issued: '2026-12-12T10:13:02Z',
    ...over,
  }
  return [
    'CostSnap proof v1',
    ...Object.entries(lines)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => `${k}: ${v}`),
  ].join('\n')
}

const expected = { wallet: WALLET, payment: PAYMENT, receiptHash: HASH, sample: false }

describe('proofTextProblem', () => {
  it('accepts the proof of this wallet, payment and file', () => {
    expect(proofTextProblem(text(), expected)).toBeNull()
    expect(proofTextProblem(text(), { ...expected, receiptHash: HASH.toUpperCase() })).toBeNull()
  })

  it('says when the text was prepared for another wallet', () => {
    expect(proofTextProblem(text(), { ...expected, wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' })).toBe(
      'other_wallet',
    )
  })

  it('refuses another payment, another file, or a sample line where none belongs', () => {
    expect(proofTextProblem(text(), { ...expected, payment: 'Other111' })).toBe('mismatch')
    expect(proofTextProblem(text(), { ...expected, receiptHash: 'b'.repeat(64) })).toBe('mismatch')
    expect(proofTextProblem(text({ sample: 'demo receipt; public payment by X, not by the signer' }), expected)).toBe(
      'mismatch',
    )
    expect(proofTextProblem(text(), { ...expected, sample: true })).toBe('mismatch')
  })

  it('refuses anything that is not a plain CostSnap proof', () => {
    expect(proofTextProblem(`example.org wants you to sign in with your Solana account:\n${WALLET}`, expected)).toBe(
      'mismatch',
    )
    expect(proofTextProblem(`${text()}\nnonce: 123`, expected)).toBe('mismatch')
    expect(proofTextProblem(`${text()}\nvalue: 1.00 UAH`, expected)).toBe('mismatch')
    expect(proofTextProblem(text({ value: null }), expected)).toBe('mismatch')
    expect(proofTextProblem(text({ issued: '2026-12-12T10:13:02Z\u0000' }), expected)).toBe('mismatch')
    expect(proofTextProblem(`${text()}\r`, expected)).toBe('mismatch')
    expect(proofTextProblem(`CostSnap proof v2\n${text().split('\n').slice(1).join('\n')}`, expected)).toBe('mismatch')
  })
})

describe('proofTextIsSample', () => {
  it('reads the sample line of the text, whatever the merchant', () => {
    expect(proofTextIsSample(text({ sample: `demo receipt; public payment by ${WALLET}, not by the signer` }))).toBe(
      true,
    )
    expect(proofTextIsSample(text())).toBe(false)
    // A merchant called SAMPLE is not a sample line.
    expect(proofTextIsSample(text({ 'receipt total': '2215.00 UAH on 2026-12-10 21:53 Europe/Kyiv SAMPLE' }))).toBe(
      false,
    )
  })
})

describe('paymentExplorerUrl', () => {
  it('links base58 signatures only', () => {
    expect(paymentExplorerUrl(PAYMENT)).toBe(`https://explorer.solana.com/tx/${PAYMENT}`)
    expect(paymentExplorerUrl('../address/x')).toBeNull()
    expect(paymentExplorerUrl('solana:pay?x=1')).toBeNull()
  })
})
