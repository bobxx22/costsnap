import { describe, expect, it } from 'vitest'
import { fiatDecimals, formatFiat, isSampleReceipt, parseAmountInput } from './design/utils/format'

const receipt = (merchant: string | null) => ({
  date: '2026-12-10',
  time: '21:53',
  timeZone: 'Europe/Kyiv',
  amount: 1,
  currency: 'UAH',
  merchant,
  unsure: [],
})

describe('parseAmountInput', () => {
  it('reads decimal commas and points', () => {
    expect(parseAmountInput('12,50')).toBe(12.5)
    expect(parseAmountInput('12.5')).toBe(12.5)
    expect(parseAmountInput('12,')).toBe(12)
    expect(parseAmountInput('346')).toBe(346)
  })

  it('reads thousands separators instead of taking them for decimals', () => {
    expect(parseAmountInput('1,234')).toBe(1234)
    expect(parseAmountInput('1.234')).toBe(1234)
    expect(parseAmountInput('1,234.50')).toBe(1234.5)
    expect(parseAmountInput('1.234,50')).toBe(1234.5)
    expect(parseAmountInput('1 234,50')).toBe(1234.5)
    expect(parseAmountInput('1\u00a0234,50')).toBe(1234.5)
    expect(parseAmountInput('1,234,567')).toBe(1234567)
    expect(parseAmountInput('1,234.')).toBe(1234)
  })

  it('keeps three decimals for currencies printed with three', () => {
    expect(parseAmountInput('12.345', 'KWD')).toBe(12.345)
    expect(parseAmountInput('12,345', 'bhd')).toBe(12.345)
    expect(parseAmountInput('12.345', 'UAH')).toBe(12345)
    // Iraqi dinar totals are printed in thousands, without decimals.
    expect(parseAmountInput('25,000', 'IQD')).toBe(25000)
  })

  it('shows money with the decimals of its currency, as the proof text has them', () => {
    expect(fiatDecimals('KWD')).toBe(3)
    expect(fiatDecimals('iqd')).toBe(2)
    expect(formatFiat(12.345, 'KWD')).toBe('12.345 KWD')
    expect(formatFiat(2215, 'uah')).toBe('2,215.00 UAH')
  })

  it('gives NaN for what is not a number', () => {
    expect(parseAmountInput('')).toBeNaN()
    expect(parseAmountInput('1,2.3,4')).toBeNaN()
    expect(parseAmountInput('12a')).toBeNaN()
  })
})

describe('isSampleReceipt', () => {
  it('marks demo receipts by the capital word SAMPLE only', () => {
    expect(isSampleReceipt(receipt('SAMPLE Bistro Podil'))).toBe(true)
    expect(isSampleReceipt(receipt('Sample Coffee Roasters'))).toBe(false)
    expect(isSampleReceipt(receipt('Samples Ltd'))).toBe(false)
    expect(isSampleReceipt(receipt(null))).toBe(false)
  })
})
