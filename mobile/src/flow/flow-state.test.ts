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
