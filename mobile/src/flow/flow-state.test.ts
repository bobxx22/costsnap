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
    const key = matchKey('W', receiptKyivDinner, false)
    let s = flowReducer({ ...begun(), fields: receiptKyivDinner }, { type: 'match-start', key })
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
    let s = flowReducer(begun(), { type: 'match-start', key })
    s = flowReducer(s, { type: 'match-done', key, options: [], suggested: null, at: 1 })
    expect(s.match.state).toBe('empty')
  })

  it('ignores an answer for a search that was replaced', () => {
    let s = flowReducer(begun(), { type: 'match-start', key: 'old' })
    s = flowReducer(s, { type: 'match-start', key: 'new' })
    s = flowReducer(s, { type: 'match-done', key: 'old', options: [option(0)], suggested: 'x', at: 1 })
    expect(s.match.state).toBe('loading')
  })

  it('a new search clears the selection and any signing error', () => {
    let s = flowReducer(begun(), {
      type: 'signing',
      state: 'error',
      error: { kind: 'sign_rejected', message: 'x', retryable: true },
    })
    s = flowReducer(s, { type: 'match-start', key: 'k' })
    expect(s.signing).toBe('idle')
    expect(s.signError).toBeNull()
    expect(s.selected).toBeNull()
  })

  it('search key changes with the wallet, the fields and the sample flag', () => {
    const a = matchKey('W1', receiptKyivDinner, false)
    expect(matchKey('W2', receiptKyivDinner, false)).not.toBe(a)
    expect(matchKey('W1', { ...receiptKyivDinner, amount: 1841 }, false)).not.toBe(a)
    expect(matchKey('W1', receiptKyivDinner, true)).not.toBe(a)
    expect(matchKey('W1', { ...receiptKyivDinner, merchant: 'Other' }, false)).toBe(a)
  })
})
