/**
 * The text the server asks the wallet to sign, checked on the phone before the wallet sees it: a CostSnap proof
 * (server/src/lib/attestation.ts) about exactly this wallet, this payment and this receipt file, in plain lines and
 * nothing else. A server answer that is not such a text is never signed.
 */

const HEADER = 'CostSnap proof v1'
const KEYS = ['signer', 'receipt sha256', 'receipt total', 'payment', 'paid', 'rate', 'fx', 'value', 'sample', 'issued']
const REQUIRED = ['signer', 'receipt sha256', 'receipt total', 'payment', 'paid', 'rate', 'value', 'issued']

export interface ExpectedProof {
  /** The connected wallet, which signs. */
  wallet: string
  /** Signature of the payment the user picked. */
  payment: string
  /** SHA-256 of the receipt file the search was made for, hex. */
  receiptHash: string
  /** The judge path: the text must say it is a sample, and only then. */
  sample: boolean
}

/** Why the text may not be signed: another wallet's proof, or anything else that does not fit. Null when it fits. */
export function proofTextProblem(text: string, expected: ExpectedProof): 'other_wallet' | 'mismatch' | null {
  if (text.length > 1200 || !/^[\x20-\x7E\n]+$/.test(text)) return 'mismatch'
  const lines = text.split('\n')
  if (lines[0] !== HEADER) return 'mismatch'
  const fields = new Map<string, string>()
  for (const line of lines.slice(1)) {
    const key = KEYS.find((k) => line.startsWith(`${k}: `))
    if (!key || fields.has(key)) return 'mismatch'
    fields.set(key, line.slice(key.length + 2))
  }
  if (REQUIRED.some((key) => !fields.has(key))) return 'mismatch'
  if (fields.get('signer') !== expected.wallet) return 'other_wallet'
  if (fields.get('payment') !== expected.payment) return 'mismatch'
  if (fields.get('receipt sha256') !== expected.receiptHash.toLowerCase()) return 'mismatch'
  if (fields.has('sample') !== expected.sample) return 'mismatch'
  return null
}

/**
 * Whether a proof text says it is a sample (its "sample:" line): the judge path, or a test build's demo payer. The
 * payment it names is then a public one, not the signer's.
 */
export function proofTextIsSample(text: string): boolean {
  return text.split('\n').some((line) => line.startsWith('sample: '))
}

/** Explorer link for a payment, made on the phone from its signature; null when the signature is not base58. */
export function paymentExplorerUrl(signature: string): string | null {
  return /^[1-9A-HJ-NP-Za-km-z]{32,90}$/.test(signature) ? `https://explorer.solana.com/tx/${signature}` : null
}
