import { describe, expect, it } from 'vitest'
import { proof } from '../design/mocks'
import { SAMPLE_RECEIPT_SHA256 } from '../sample-receipt-data'
import { isSampleProof, proofEmailBody, proofEmailSubject } from './proof-email'

const SAMPLE_WORDING = "signed by the connected wallet for the sample's public payment."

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
    expect(body).toContain('A CostSnap proof of a receipt and the Solana payment for it, signed by the paying wallet.')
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

  it("words a sample's public payment as not the signer's, from its signed text or the sample file", () => {
    const fromText = { ...proof, sample: true }
    const fromFile = { ...proof, receiptHash: SAMPLE_RECEIPT_SHA256 }
    for (const sample of [fromText, fromFile]) {
      expect(isSampleProof(sample)).toBe(true)
      const body = proofEmailBody(sample, false)
      expect(body).toContain(SAMPLE_WORDING)
      expect(body).not.toContain('signed by the paying wallet')
      expect(body).toContain('This is a SAMPLE proof, made with the demo receipt.')
    }
    // A test build's demo payer: the person's own receipt, with a text that says sample.
    const ownReceipt = { ...proof.valuation.receipt, merchant: 'Puzata Hata' }
    const demo = { ...proof, valuation: { ...proof.valuation, receipt: ownReceipt }, sample: true }
    expect(proofEmailBody(demo, false)).toContain(SAMPLE_WORDING)
  })

  it('never takes a merchant called SAMPLE for a sample, and goes by the signed text first', () => {
    // The mock merchant says SAMPLE, but neither the text nor the file does.
    expect(isSampleProof(proof)).toBe(false)
    expect(proofEmailBody(proof, false)).not.toContain('SAMPLE proof')
    expect(isSampleProof({ ...proof, sample: false, receiptHash: SAMPLE_RECEIPT_SHA256 })).toBe(false)
  })
})
