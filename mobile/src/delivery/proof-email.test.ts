import { describe, expect, it } from 'vitest'
import { proof } from '../design/mocks'
import { proofEmailBody, proofEmailSubject } from './proof-email'

describe('proof email', () => {
  it('names the total and the merchant in the subject', () => {
    expect(proofEmailSubject(proof)).toBe('CostSnap proof: 1,840.00 UAH, SAMPLE Bistro Podil')
    const noMerchant = {
      ...proof,
      valuation: { ...proof.valuation, receipt: { ...proof.valuation.receipt, merchant: null } },
    }
    expect(proofEmailSubject(noMerchant)).toBe('CostSnap proof: 1,840.00 UAH')
  })

  it('says what the proof shows and where to check it', () => {
    const body = proofEmailBody(proof, true)
    expect(body).toContain('This is a SAMPLE proof, made with the demo receipt.')
    expect(body).toContain('Receipt: SAMPLE Bistro Podil, 2026-12-10 21:14 (Europe/Kyiv)')
    expect(body).toContain('Total on the receipt: 1,840.00 UAH')
    expect(body).toContain('Paid: 44.37 USDC on 10 Dec, 19:17 UTC')
    expect(body).toContain('Worth then: 1,840.91 UAH (5-minute price)')
    expect(body).toContain('Gap to the receipt: -0.91 UAH')
    expect(body).toContain(`Check the proof: ${proof.verifyUrl}`)
    expect(body).toContain(`Receipt SHA-256: ${proof.receiptHash}`)
    expect(body).toContain('The attached file is the receipt this proof names.')
  })

  it('does not mention a file that is not attached', () => {
    expect(proofEmailBody(proof, false)).not.toContain('attached')
  })
})
