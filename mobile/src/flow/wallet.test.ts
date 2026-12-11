import { describe, expect, it } from 'vitest'
import { signatureOf } from '@/components/seeker-wallet-provider'
import { ERRORS, walletError } from './errors'
import { walletStateOf } from './wallet-state'

describe('signatureOf', () => {
  it('takes the last 64 bytes of a signed message', () => {
    const message = new TextEncoder().encode('CostSnap proof v1')
    const signature = Uint8Array.from({ length: 64 }, (_, i) => i)
    const signed = new Uint8Array([...message, ...signature])
    expect(Array.from(signatureOf(signed))).toEqual(Array.from(signature))
  })

  it('accepts a bare signature', () => {
    const signature = Uint8Array.from({ length: 64 }, (_, i) => 255 - i)
    expect(Array.from(signatureOf(signature))).toEqual(Array.from(signature))
  })

  it('refuses anything shorter than a signature', () => {
    expect(() => signatureOf(new Uint8Array(10))).toThrow()
    expect(() => signatureOf(undefined)).toThrow()
  })
})

describe('walletError', () => {
  it('treats a decline, a closed session and a cancel as a cancelled signature', () => {
    for (const code of ['request-declined', 'authorization-declined', 'cancelled', 'session-closed']) {
      expect(walletError({ code })).toBe(ERRORS.signCancelled)
    }
  })

  it('names a missing wallet and falls back otherwise', () => {
    expect(walletError({ code: 'no-wallet-found' })).toBe(ERRORS.noWallet)
    expect(walletError(new Error('boom'))).toBe(ERRORS.walletFailed)
  })
})

describe('walletStateOf', () => {
  it('shortens the connected address for the chip', () => {
    const state = walletStateOf({
      account: { address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', label: 'x' },
      connecting: false,
    })
    expect(state).toEqual({
      status: 'connected',
      address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      label: '7xKX…gAsU',
    })
  })

  it('reports connecting and disconnected', () => {
    expect(walletStateOf({ account: undefined, connecting: true }).status).toBe('connecting')
    expect(walletStateOf({ account: undefined, connecting: false })).toEqual({
      status: 'disconnected',
      address: null,
      label: null,
    })
  })
})
