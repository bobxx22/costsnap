/**
 * The text the wallet signs to sign in, checked on the phone before the wallet sees it: exactly a CostSnap sign-in
 * (server/src/lib/session.ts) for this wallet, in these five lines and nothing else. A text that is not such a sign-in
 * (a proof, anything that could be taken for one, another wallet's) is never signed. Its age is the server's to check:
 * the phone's clock may be wrong.
 */

const HEADER = 'CostSnap sign-in'
const NOTE = 'Signing this only signs you in to CostSnap. It moves no funds and costs nothing.'

/** Why the text may not be signed, or null when it is a sign-in text for `wallet`. */
export function signInTextProblem(text: string, wallet: string): 'other_wallet' | 'mismatch' | null {
  if (text.length > 400 || !/^[\x20-\x7E\n]+$/.test(text)) return 'mismatch'
  const lines = text.split('\n')
  if (lines.length !== 5 || lines[0] !== HEADER || lines[4] !== NOTE) return 'mismatch'
  if (!/^wallet: [1-9A-HJ-NP-Za-km-z]{32,44}$/.test(lines[1]!)) return 'mismatch'
  if (!/^nonce: [A-Za-z0-9_-]{22}$/.test(lines[2]!)) return 'mismatch'
  if (!/^issued: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(lines[3]!)) return 'mismatch'
  if (lines[1] !== `wallet: ${wallet}`) return 'other_wallet'
  return null
}
