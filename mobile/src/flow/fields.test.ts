import { describe, expect, it } from 'vitest'
import { receiptKyivDinner } from '../design/mocks'
import { fieldProblem } from './fields'

describe('fieldProblem', () => {
  it('accepts a complete receipt and one without a time', () => {
    expect(fieldProblem(receiptKyivDinner)).toBeNull()
    expect(fieldProblem({ ...receiptKyivDinner, time: null })).toBeNull()
    expect(fieldProblem({ ...receiptKyivDinner, currency: 'eur' })).toBeNull()
  })

  it('names the field the server would refuse', () => {
    expect(fieldProblem({ ...receiptKyivDinner, amount: 0 })).toMatch(/total/)
    expect(fieldProblem({ ...receiptKyivDinner, currency: 'USDC' })).toMatch(/currency/)
    expect(fieldProblem({ ...receiptKyivDinner, date: '10.12.2026' })).toMatch(/date/)
    expect(fieldProblem({ ...receiptKyivDinner, time: '21.53' })).toMatch(/time is written/)
    expect(fieldProblem({ ...receiptKyivDinner, time: '25:00' })).toMatch(/time is written/)
    expect(fieldProblem({ ...receiptKyivDinner, timeZone: 'Mars/Olympus' })).toMatch(/time zone/)
  })
})
