import { describe, expect, it } from 'vitest'
import type { MatchOption } from '../api/types'
import { candidates, receiptKyivDinner, valuation } from '../design/mocks'
import { flowReducer, initialState, matchKey, selectedOption, STEP_LABELS, type FlowState } from './flow-state'

const file = { uri: 'file:///r.jpg', mime: 'image/jpeg', hash: 'a'.repeat(64) }
const option = (i: number): MatchOption => ({
  candidate: candidates[i]!,
  valuation: { ...valuation, payment: candidates[i]!.payment },
  attestation: { message: `text ${i}`, token: `token ${i}` },
})

function begun(): FlowState {
  return flowReducer(initialState, { type: 'begin', source: 'camera', file, fields: null })
}

describe('flowReducer', () => {
  it('starts a photo with the first step done and reading next', () => {
    const s = begun()
    expect(s.file).toEqual(file)
    expect(s.steps.map((x) => x.state)).toEqual(['done', 'active', 'waiting'])
    expect(s.steps.map((x) => x.label)).toEqual([...STEP_LABELS])
  })

  it('marks the failing step and keeps the file for a retry or typing by hand', () => {
    const error = { kind: 'unreadable_receipt' as const, message: 'x', retryable: true }
    const s = flowReducer(begun(), { type: 'read-failed', step: 1, error })
    expect(s.steps.map((x) => x.state)).toEqual(['done', 'failed', 'waiting'])
    expect(s.readError).toBe(error)
    expect(s.file).toEqual(file)
    const retried = flowReducer(s, { type: 'reading', step: 1 })
    expect(retried.readError).toBeNull()
    expect(retried.steps[1]!.state).toBe('active')
  })

  it('finishes reading with every step done and the fields set', () => {
    const s = flowReducer(begun(), { type: 'read-done', fields: receiptKyivDinner })
    expect(s.steps.every((x) => x.state === 'done')).toBe(true)
    expect(s.fields).toEqual(receiptKyivDinner)
  })

  it('preselects only what the server suggested', () => {
    const key = matchKey('W', receiptKyivDinner, false, file.hash)
    let s = flowReducer({ ...begun(), fields: receiptKyivDinner }, { type: 'match-start', key, receiptHash: file.hash })
    expect(s.match.state).toBe('loading')
    s = flowReducer(s, { type: 'match-done', key, options: [option(0), option(1)], suggested: null, at: 1 })
    expect(s.match.state).toBe('ready')
    expect(s.selected).toBeNull()
    expect(selectedOption(s)).toBeUndefined()
    s = flowReducer(s, { type: 'select', signature: candidates[1]!.payment.signature })
    expect(selectedOption(s)?.attestation.token).toBe('token 1')
  })

  it('shows "empty" when no payment was found', () => {
    const key = 'k'
    let s = flowReducer(begun(), { type: 'match-start', key, receiptHash: file.hash })
    s = flowReducer(s, { type: 'match-done', key, options: [], suggested: null, at: 1 })
    expect(s.match.state).toBe('empty')
  })

  it('ignores an answer for a search that was replaced', () => {
    let s = flowReducer(begun(), { type: 'match-start', key: 'old', receiptHash: file.hash })
    s = flowReducer(s, { type: 'match-start', key: 'new', receiptHash: file.hash })
    s = flowReducer(s, { type: 'match-done', key: 'old', options: [option(0)], suggested: 'x', at: 1 })
    expect(s.match.state).toBe('loading')
  })

  it('a new search clears the selection and any signing error', () => {
    let s = flowReducer(begun(), {
      type: 'signing',
      state: 'error',
      error: { kind: 'sign_rejected', message: 'x', retryable: true },
    })
    s = flowReducer(s, { type: 'match-start', key: 'k', receiptHash: file.hash })
    expect(s.signing).toBe('idle')
    expect(s.signError).toBeNull()
    expect(s.selected).toBeNull()
  })

  it('shows the receipt file on its way before the wallet is asked, and clears a past error', () => {
    let s = flowReducer(begun(), {
      type: 'signing',
      state: 'error',
      error: { kind: 'network', message: 'x', retryable: true },
    })
    s = flowReducer(s, { type: 'signing', state: 'uploading' })
    expect(s.signing).toBe('uploading')
    expect(s.signError).toBeNull()
    s = flowReducer(s, { type: 'signing', state: 'awaiting_wallet' })
    expect(s.signing).toBe('awaiting_wallet')
  })

  it('stops showing a signing that was still saving the receipt when the result is left', () => {
    const uploading = flowReducer(begun(), { type: 'signing', state: 'uploading' })
    expect(flowReducer(uploading, { type: 'leave-result' }).signing).toBe('idle')
    // In the wallet, on its way to Solana, or ended with an error: it goes on, or says how it ended.
    for (const state of ['awaiting_wallet', 'sending', 'idle'] as const) {
      const s = flowReducer(begun(), { type: 'signing', state })
      expect(flowReducer(s, { type: 'leave-result' })).toBe(s)
    }
    const error = { kind: 'network' as const, message: 'x', retryable: true }
    const failed = flowReducer(begun(), { type: 'signing', state: 'error', error })
    expect(flowReducer(failed, { type: 'leave-result' })).toBe(failed)
  })

  it('keeps a pasted transaction signature for the receipt in hand only', () => {
    const pasted = candidates[0]!.payment.signature
    let s = flowReducer({ ...begun(), fields: receiptKyivDinner }, { type: 'paste-signature', signature: pasted })
    expect(s.pastedSignature).toBe(pasted)
    // Editing the fields keeps it; going back to the search clears it; a new receipt starts without one.
    s = flowReducer(s, { type: 'set-fields', fields: { ...receiptKyivDinner, merchant: 'Other' } })
    expect(s.pastedSignature).toBe(pasted)
    expect(flowReducer(s, { type: 'paste-signature', signature: null }).pastedSignature).toBeNull()
    expect(flowReducer(s, { type: 'begin', source: 'camera', file, fields: null }).pastedSignature).toBeNull()
    expect(flowReducer(s, { type: 'reset' }).pastedSignature).toBeNull()
  })

  it('a pasted transaction is a different search from the one around the receipt time', () => {
    const pasted = candidates[0]!.payment.signature
    const around = matchKey('W', receiptKyivDinner, false, file.hash, null)
    const one = matchKey('W', receiptKyivDinner, false, file.hash, pasted)
    expect(one).not.toBe(around)
    expect(matchKey('W', receiptKyivDinner, false, file.hash, candidates[1]!.payment.signature)).not.toBe(one)
    expect(matchKey('W', receiptKyivDinner, false, file.hash)).toBe(around)
    // An answer for the search around the time is not taken for the pasted one.
    let s = flowReducer(
      { ...begun(), fields: receiptKyivDinner },
      { type: 'match-start', key: around, receiptHash: file.hash },
    )
    s = flowReducer(s, { type: 'match-start', key: one, receiptHash: file.hash })
    s = flowReducer(s, { type: 'match-done', key: around, options: [option(1)], suggested: null, at: 1 })
    expect(s.match.state).toBe('loading')
    s = flowReducer(s, { type: 'match-done', key: one, options: [option(0)], suggested: null, at: 2 })
    expect(s.match.options).toEqual([option(0)])
  })

  it('search key changes with the wallet, the fields, the sample flag and the receipt file', () => {
    const a = matchKey('W1', receiptKyivDinner, false, file.hash)
    expect(matchKey('W2', receiptKyivDinner, false, file.hash)).not.toBe(a)
    expect(matchKey('W1', { ...receiptKyivDinner, amount: 1841 }, false, file.hash)).not.toBe(a)
    expect(matchKey('W1', receiptKyivDinner, true, file.hash)).not.toBe(a)
    expect(matchKey('W1', receiptKyivDinner, false, 'b'.repeat(64))).not.toBe(a)
    expect(matchKey('W1', { ...receiptKyivDinner, merchant: 'Other' }, false, file.hash)).toBe(a)
  })

  it('keeps the receipt file a search was made for through its answer', () => {
    const key = matchKey('W', receiptKyivDinner, false, file.hash)
    let s = flowReducer({ ...begun(), fields: receiptKyivDinner }, { type: 'match-start', key, receiptHash: file.hash })
    s = flowReducer(s, { type: 'match-done', key, options: [option(0)], suggested: null, at: 1 })
    expect(s.match.receiptHash).toBe(file.hash)
    s = flowReducer(s, { type: 'match-failed', key, error: { kind: 'network', message: 'x', retryable: true } })
    expect(s.match.receiptHash).toBe(file.hash)
  })

  it('does not take an answer for an earlier photo of the same receipt', () => {
    const photoA = matchKey('W', receiptKyivDinner, false, 'a'.repeat(64))
    const photoB = matchKey('W', receiptKyivDinner, false, 'b'.repeat(64))
    let s = flowReducer(
      { ...begun(), fields: receiptKyivDinner },
      { type: 'match-start', key: photoA, receiptHash: 'a'.repeat(64) },
    )
    s = flowReducer(s, { type: 'match-start', key: photoB, receiptHash: 'b'.repeat(64) })
    s = flowReducer(s, { type: 'match-done', key: photoA, options: [option(0)], suggested: 'x', at: 1 })
    expect(s.match.state).toBe('loading')
    expect(s.match.receiptHash).toBe('b'.repeat(64))
  })
})
