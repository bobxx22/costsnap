import type { Proof } from '../design/contract'
import {
  formatFiat,
  formatIsoDateTime,
  formatSignedFiat,
  formatTokenAmount,
  granularityLabel,
} from '../design/utils/format'
import { SAMPLE_RECEIPT_SHA256 } from '../sample-receipt-data'
import type { KeptProof } from '../storage/proofs'

/** "CostSnap proof: 1,840.00 UAH, Puzata Hata" (no merchant when the receipt prints none). */
export function proofEmailSubject(proof: Proof): string {
  const receipt = proof.valuation.receipt
  const merchant = receipt.merchant?.replace(/\s+/g, ' ').trim()
  return `CostSnap proof: ${formatFiat(receipt.amount, receipt.currency)}${merchant ? `, ${merchant}` : ''}`
}

/**
 * Whether a proof is a sample: what its signed text said (kept with the proofs written on this phone), else, for a
 * proof from elsewhere, whether it names the bundled sample receipt file. Never decided from the merchant's name.
 */
export function isSampleProof(proof: KeptProof): boolean {
  return proof.sample ?? proof.receiptHash.toLowerCase() === SAMPLE_RECEIPT_SHA256
}

/**
 * The plain-text email of a proof: what it says, the link anyone can check it at, and, when the receipt file is
 * attached, how to check the file against it.
 */
export function proofEmailBody(proof: KeptProof, fileAttached: boolean): string {
  const { receipt, payment, rate } = proof.valuation
  const merchant = receipt.merchant?.replace(/\s+/g, ' ').trim()
  const when = `${receipt.date}${receipt.time ? ` ${receipt.time}` : ''} (${receipt.timeZone})`
  // A sample's payment is a public one: the wallet that signed the proof did not make it.
  const sample = isSampleProof(proof)
  const lines = [
    sample
      ? "A CostSnap proof of a receipt and a Solana payment, signed by the connected wallet for the sample's public payment."
      : 'A CostSnap proof of a receipt and the Solana payment for it, signed by the paying wallet.',
    ...(sample ? ['This is a SAMPLE proof, made with the demo receipt.'] : []),
    '',
    `Receipt: ${merchant || 'no merchant printed'}, ${when}`,
    `Total on the receipt: ${formatFiat(receipt.amount, receipt.currency)}`,
    `Paid: ${formatTokenAmount(payment.amount, payment.token.symbol)} on ${formatIsoDateTime(payment.time)}`,
    `Worth then: ${formatFiat(proof.valuation.valueInReceiptCurrency, receipt.currency)} (${granularityLabel(rate.granularity).toLowerCase()})`,
    `Gap to the receipt: ${formatSignedFiat(proof.valuation.gapToReceipt, receipt.currency)}`,
    '',
    `Check the proof: ${proof.verifyUrl}`,
    `Receipt SHA-256: ${proof.receiptHash}`,
  ]
  if (fileAttached) {
    lines.push(
      '',
      'The attached file is the receipt this proof names. Drop it on the proof page to check that its SHA-256 matches.',
    )
  }
  return lines.join('\n')
}
